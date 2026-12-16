import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import Database from 'better-sqlite3';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  Dept,
  DEFAULT_SETTINGS,
  isSettings,
  Role,
  type ScheduleSegment,
  type SegmentState,
  type Settings,
  type Staff,
  type WeeklyAssignment,
  type WeeklySchedule,
} from '@app/types';
import {
  generateWeeklyAssignments,
  getChangedWeekStarts,
  getSegmentWeeks,
} from '../weekly';

let database: Database.Database;

type StaffRow = {
  id: number;
  firstName: string;
  lastName: string;
  title: string;
  role: number;
  workingDays: number | null;
  departments: string;
  startTime: string;
  preferredWorkingDays: string;
  isLeader: number;
  inOrientation: number;
  canTakeCall: number;
};

type SegmentRow = {
  id: number;
  startDate: string;
  endDate: string;
  status: 'draft' | 'confirmed';
  createdAt: string;
  state: string;
};

type WeeklyScheduleRow = {
  id: number;
  segmentId: number;
  weekStart: string;
  confirmed: number;
  assignments: string;
};

const isISODate = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) &&
  new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;

const isDepartment = (value: unknown): value is Dept =>
  value === Dept.PACU || value === Dept.PROC || value === Dept.PRE;

const isWeeklyDepartment = (value: unknown): value is Dept | 'CHARGE' =>
  isDepartment(value) || value === 'CHARGE';

const isDepartments = (value: unknown): value is Dept[] =>
  Array.isArray(value) && value.every(isDepartment);

const isPreferredWorkingDays = (
  value: unknown,
): value is boolean[] | undefined => {
  if (value === undefined || (Array.isArray(value) && value.length === 0)) {
    return true;
  }
  if (
    !Array.isArray(value) ||
    value.length !== 7 ||
    !value.every((day) => typeof day === 'boolean')
  ) {
    return false;
  }
  return true;
};

const isValidWorkingDays = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 7;

function assertValidStaff(
  value: unknown,
  allowPreferredDayMismatch = false,
): asserts value is Omit<Staff, 'id'> {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('Invalid staff record.');
  }

  const staff = value as Record<string, unknown>;
  const timeIsValid =
    typeof staff.startTime === 'string' &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(staff.startTime);

  if (
    typeof staff.firstName !== 'string' ||
    staff.firstName.trim().length === 0 ||
    typeof staff.lastName !== 'string' ||
    staff.lastName.trim().length === 0 ||
    typeof staff.title !== 'string' ||
    (staff.role !== Role.Nurse &&
      staff.role !== Role.PRN &&
      staff.role !== Role.Tech &&
      staff.role !== Role.ChargeNurse) ||
    (staff.role === Role.PRN
      ? staff.workingDays !== undefined
      : !isValidWorkingDays(staff.workingDays)) ||
    !isDepartments(staff.departments) ||
    new Set(staff.departments).size !== staff.departments.length ||
    (staff.role === Role.ChargeNurse && staff.departments.length !== 0) ||
    !timeIsValid ||
    !isPreferredWorkingDays(staff.preferredWorkingDays) ||
    (!allowPreferredDayMismatch &&
      staff.role !== Role.PRN &&
      Array.isArray(staff.preferredWorkingDays) &&
      staff.preferredWorkingDays.some(Boolean) &&
      staff.preferredWorkingDays.filter(Boolean).length !== staff.workingDays) ||
    typeof staff.isLeader !== 'boolean' ||
    typeof staff.inOrientation !== 'boolean' ||
    (staff.canTakeCall !== undefined &&
      typeof staff.canTakeCall !== 'boolean') ||
    !Array.isArray(staff.ipcIds) ||
    !staff.ipcIds.every((id) => Number.isSafeInteger(id) && id > 0) ||
    new Set(staff.ipcIds).size !== staff.ipcIds.length
  ) {
    throw new TypeError('Invalid staff record.');
  }
}

const listStaff = (): Staff[] => {
  const rows = database
    .prepare(
      `SELECT id, first_name AS firstName, last_name AS lastName, title,
              role, working_days AS workingDays, departments,
              start_time AS startTime,
              preferred_working_days AS preferredWorkingDays,
              is_leader AS isLeader, in_orientation AS inOrientation,
              can_take_call AS canTakeCall
       FROM staff
       ORDER BY
         CASE role
           WHEN ${Role.Nurse} THEN 0
           WHEN ${Role.PRN} THEN 1
           WHEN ${Role.Tech} THEN 2
           ELSE 3
         END,
         first_name COLLATE NOCASE, last_name COLLATE NOCASE, id`,
    )
    .all() as StaffRow[];
  const conflicts = database
    .prepare(
      'SELECT staff_id AS staffId, conflict_id AS conflictId FROM staff_ipc',
    )
    .all() as { staffId: number; conflictId: number }[];
  const conflictsByStaffId = new Map<number, number[]>();

  for (const { staffId, conflictId } of conflicts) {
    const ids = conflictsByStaffId.get(staffId) ?? [];
    ids.push(conflictId);
    conflictsByStaffId.set(staffId, ids);
  }

  return rows.map((row) => {
    const departments: unknown = JSON.parse(row.departments);
    const preferredWorkingDays: unknown = JSON.parse(row.preferredWorkingDays);
    if (!isDepartments(departments)) {
      throw new Error(`Stored departments are invalid for staff ${row.id}.`);
    }
    if (!isPreferredWorkingDays(preferredWorkingDays)) {
      throw new Error(
        `Stored preferred working days are invalid for staff ${row.id}.`,
      );
    }

    return {
      ...row,
      role: row.role as Role,
      workingDays: row.workingDays ?? undefined,
      departments,
      preferredWorkingDays:
        preferredWorkingDays?.some(Boolean) ? preferredWorkingDays : undefined,
      isLeader: Boolean(row.isLeader),
      inOrientation: Boolean(row.inOrientation),
      canTakeCall: Boolean(row.canTakeCall),
      ipcIds: conflictsByStaffId.get(row.id) ?? [],
    };
  });
};

const getStaff = (id: number): Staff | null =>
  listStaff().find((staff) => staff.id === id) ?? null;

function assertValidSegmentState(value: unknown): asserts value is SegmentState {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('Invalid schedule draft.');
  }
  const state = value as Record<string, unknown>;
  if (
    !['start-date', 'fmla', 'pto', 'prn', 'review'].includes(
      String(state.step),
    ) ||
    !isISODate(state.startDate) ||
    !isISODate(state.endDate) ||
    !Array.isArray(state.fmlaEntries) ||
    !state.fmlaEntries.every((entry) => {
      if (typeof entry !== 'object' || entry === null) return false;
      const fmla = entry as Record<string, unknown>;
      return (
        Number.isSafeInteger(fmla.staffId) &&
        Number(fmla.staffId) > 0 &&
        typeof fmla.onFmla === 'boolean' &&
        (fmla.startDate === null || isISODate(fmla.startDate)) &&
        (fmla.endDate === null || isISODate(fmla.endDate)) &&
        typeof fmla.rolledOver === 'boolean' &&
        isISODate(state.startDate) &&
        isISODate(state.endDate) &&
        String(fmla.endDate ?? state.endDate) >
          String(fmla.startDate ?? state.startDate)
      );
    }) ||
    !Array.isArray(state.ptoDates) ||
    !state.ptoDates.every((key) => typeof key === 'string') ||
    !Array.isArray(state.prnDates) ||
    !state.prnDates.every((key) => typeof key === 'string') ||
    !Array.isArray(state.onCall) ||
    !state.onCall.every((key) => typeof key === 'string') ||
    (state.onCallDepartments !== undefined &&
      (typeof state.onCallDepartments !== 'object' ||
        state.onCallDepartments === null ||
        Array.isArray(state.onCallDepartments) ||
        !Object.values(state.onCallDepartments).every(
          (department) => department === Dept.PACU || department === Dept.PROC,
        ))) ||
    (state.weekendOnCall !== undefined &&
      (!Array.isArray(state.weekendOnCall) ||
        !state.weekendOnCall.every((assignment) => {
          if (typeof assignment !== 'object' || assignment === null) return false;
          const entry = assignment as Record<string, unknown>;
          return (
            isISODate(entry.weekStart) &&
            (entry.staffId === null ||
              (Number.isSafeInteger(entry.staffId) && Number(entry.staffId) > 0))
          );
        }))) ||
    (state.onCallManuallyEdited !== undefined &&
      typeof state.onCallManuallyEdited !== 'boolean') ||
    (state.onCallAutoApplied !== undefined &&
      typeof state.onCallAutoApplied !== 'boolean') ||
    !Array.isArray(state.shifts) ||
    !state.shifts.every(
      (shift) =>
        typeof shift === 'object' &&
        shift !== null &&
        Number.isSafeInteger((shift as Record<string, unknown>).staffId) &&
        isISODate((shift as Record<string, unknown>).date) &&
        ['work', 'pto', 'fmla'].includes(
          String((shift as Record<string, unknown>).kind),
        ) &&
        typeof (shift as Record<string, unknown>).countsTowardTargets ===
          'boolean',
    ) ||
    !Array.isArray(state.staffSnapshot) ||
    !state.staffSnapshot.every(
      (staffer) =>
        typeof staffer === 'object' &&
        staffer !== null &&
        Number.isSafeInteger((staffer as Record<string, unknown>).id) &&
        Number((staffer as Record<string, unknown>).id) > 0,
    ) ||
    !isSettings(state.settingsSnapshot) ||
    !Number.isSafeInteger(state.seed) ||
    typeof state.hasManualEdits !== 'boolean'
  ) {
    throw new TypeError('Invalid schedule draft.');
  }

  for (const staffer of state.staffSnapshot as Staff[]) {
    assertValidStaff(staffer, true);
  }
}

const migrateLegacyStaffSnapshot = (value: unknown): unknown => {
  if (typeof value !== 'object' || value === null) return value;
  const person = { ...value } as Record<string, unknown>;
  if (!('employment' in person)) return person;

  const employment = person.employment;
  if (employment === 2) {
    person.role = Role.PRN;
    person.workingDays = undefined;
  } else if (employment === 1) {
    person.workingDays = 3;
  } else if (employment === 0) {
    person.workingDays = 4;
  }
  delete person.employment;
  return person;
};

const mapSegmentRow = (row: SegmentRow): ScheduleSegment => {
  const parsedState: unknown = JSON.parse(row.state);
  if (typeof parsedState !== 'object' || parsedState === null) {
    throw new TypeError('Invalid schedule draft.');
  }
  const parsedStateRecord = parsedState as Record<string, unknown>;
  const state = {
    ...parsedStateRecord,
    fmlaEntries:
      'fmlaEntries' in parsedStateRecord
        ? parsedStateRecord.fmlaEntries
        : [],
    staffSnapshot:
      Array.isArray(parsedStateRecord.staffSnapshot)
        ? parsedStateRecord.staffSnapshot.map(migrateLegacyStaffSnapshot)
        : parsedStateRecord.staffSnapshot,
  };
  assertValidSegmentState(state);
  return {
    id: row.id,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status,
    createdAt: row.createdAt,
    state,
  };
};

function assertValidWeeklyAssignments(
  value: unknown,
  segment: ScheduleSegment,
  dates: string[],
): asserts value is WeeklyAssignment[] {
  if (!Array.isArray(value)) {
    throw new TypeError('Invalid weekly schedule assignments.');
  }
  const allowedDates = new Set(dates);
  const staffById = new Map(
    segment.state.staffSnapshot.map((person) => [person.id, person]),
  );
  const seen = new Set<string>();

  for (const assignment of value) {
    if (typeof assignment !== 'object' || assignment === null) {
      throw new TypeError('Invalid weekly schedule assignment.');
    }
    const item = assignment as Record<string, unknown>;
    const staffer = staffById.get(Number(item.staffId));
    const validRoom =
      item.department === Dept.PROC
        ? Number.isSafeInteger(item.room) &&
          Number(item.room) >= 1 &&
          Number(item.room) <= segment.state.settingsSnapshot.procRooms
        : item.room === null;
    const key = `${String(item.staffId)}:${String(item.date)}`;

    if (
      !staffer ||
      typeof item.staffId !== 'number' ||
      !Number.isSafeInteger(item.staffId) ||
      !allowedDates.has(String(item.date)) ||
      !segment.state.shifts.some(
        (shift) =>
          shift.staffId === item.staffId &&
          shift.date === item.date &&
          shift.kind === 'work',
      ) ||
      !isWeeklyDepartment(item.department) ||
      !validRoom ||
      typeof item.startTime !== 'string' ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(item.startTime) ||
      seen.has(key)
    ) {
      throw new TypeError('Invalid weekly schedule assignment.');
    }
    seen.add(key);
  }
}

const mapWeeklyScheduleRow = (
  row: WeeklyScheduleRow,
  segment: ScheduleSegment,
): WeeklySchedule => {
  const assignments: unknown = JSON.parse(row.assignments);
  const week = getSegmentWeeks(segment).find(
    ({ start }) => start === row.weekStart,
  );
  if (!week) throw new Error('Stored weekly schedule is outside its segment.');
  assertValidWeeklyAssignments(assignments, segment, week.dates);
  return {
    id: row.id,
    segmentId: row.segmentId,
    weekStart: row.weekStart,
    confirmed: Boolean(row.confirmed),
    assignments,
  };
};

const listSegments = (): ScheduleSegment[] =>
  (database
    .prepare(
      `SELECT id, start_date AS startDate, end_date AS endDate, status,
              created_at AS createdAt, state
       FROM schedule_segment ORDER BY created_at DESC, id DESC`,
    )
    .all() as SegmentRow[]).map(mapSegmentRow);

const saveStaff = (staff: Omit<Staff, 'id'>, id?: number): Staff => {
  assertValidStaff(staff);

  const save = database.transaction(() => {
    let staffId = id;
    if (staffId === undefined) {
      const result = database
        .prepare(
          `INSERT INTO staff
            (first_name, last_name, title, role, working_days, departments,
             start_time, preferred_working_days, is_leader, in_orientation,
             can_take_call)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          staff.firstName.trim(),
          staff.lastName.trim(),
          staff.title.trim(),
          staff.role,
          staff.workingDays ?? null,
          JSON.stringify(staff.departments),
          staff.startTime,
          JSON.stringify(staff.preferredWorkingDays ?? []),
          Number(staff.isLeader),
          Number(staff.inOrientation),
          Number(staff.canTakeCall ?? false),
        );
      staffId = Number(result.lastInsertRowid);
    } else {
      const exists = database
        .prepare('SELECT 1 FROM staff WHERE id = ?')
        .get(staffId);
      if (!exists) throw new Error(`Staff member ${staffId} does not exist.`);

      database
        .prepare(
          `UPDATE staff
           SET first_name = ?, last_name = ?, title = ?, role = ?,
               working_days = ?, departments = ?, start_time = ?,
               preferred_working_days = ?, is_leader = ?, in_orientation = ?,
               can_take_call = ?
           WHERE id = ?`,
        )
        .run(
          staff.firstName.trim(),
          staff.lastName.trim(),
          staff.title.trim(),
          staff.role,
          staff.workingDays ?? null,
          JSON.stringify(staff.departments),
          staff.startTime,
          JSON.stringify(staff.preferredWorkingDays ?? []),
          Number(staff.isLeader),
          Number(staff.inOrientation),
          Number(staff.canTakeCall ?? false),
          staffId,
        );
    }

    database
      .prepare('DELETE FROM staff_ipc WHERE staff_id = ? OR conflict_id = ?')
      .run(staffId, staffId);
    const addConflict = database.prepare(
      'INSERT INTO staff_ipc (staff_id, conflict_id) VALUES (?, ?)',
    );
    for (const conflictId of staff.ipcIds) {
      if (conflictId === staffId) {
        throw new TypeError('A staff member cannot have a conflict with themself.');
      }
      addConflict.run(staffId, conflictId);
      addConflict.run(conflictId, staffId);
    }

    return staffId;
  });

  const savedId = save();
  const savedStaff = getStaff(savedId);
  if (!savedStaff) throw new Error('Unable to load the saved staff member.');
  return savedStaff;
};

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 760,
    minWidth: 640,
    minHeight: 520,
    show: process.env.COLONDER_E2E_HEADLESS !== '1',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

const createSchedulePrintWindow = async (
  segmentId: number,
  weekStart?: string,
) => {
  if (!Number.isSafeInteger(segmentId) || segmentId < 1) {
    throw new TypeError('A valid schedule is required.');
  }
  if (
    weekStart !== undefined &&
    !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)
  ) {
    throw new TypeError('A valid schedule week is required.');
  }
  const route = weekStart
    ? `/schedules/${segmentId}/weekly/${weekStart}`
    : `/schedules/${segmentId}`;
  const printWindow = new BrowserWindow({
    width: 1280,
    height: 760,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    await printWindow.loadFile(join(__dirname, '../renderer/index.html'), {
      hash: route,
    });
    await printWindow.webContents.executeJavaScript(
      `new Promise((resolve, reject) => {
        const startedAt = Date.now();
        const check = () => {
          if (document.querySelector('${weekStart ? '.weekly-print-page' : '.history-details-grid'}')) {
            resolve(true);
          } else if (document.querySelector('#root [role="alert"]')) {
            reject(new Error('Unable to render the selected schedule.'));
          } else if (Date.now() - startedAt > 15000) {
            reject(new Error('Timed out while preparing the schedule for printing.'));
          } else {
            window.setTimeout(check, 50);
          }
        };
        check();
      })`,
    );
    return printWindow;
  } catch (error) {
    printWindow.destroy();
    throw error;
  }
};

app.whenReady().then(() => {
  if (
    process.env.COLONDER_E2E_HEADLESS === '1' &&
    process.platform === 'darwin'
  ) {
    app.dock?.hide();
  }

  const userDataPath =
    process.env.COLONDER_USER_DATA ?? app.getPath('userData');
  database = new Database(join(userDataPath, 'colonder.db'));
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      role INTEGER NOT NULL DEFAULT 0,
      working_days INTEGER,
      departments TEXT NOT NULL DEFAULT '[]',
      start_time TEXT NOT NULL DEFAULT '07:00',
      is_leader INTEGER NOT NULL DEFAULT 0,
      in_orientation INTEGER NOT NULL DEFAULT 0,
      can_take_call INTEGER NOT NULL DEFAULT 0,
      preferred_working_days TEXT NOT NULL DEFAULT '[]'
    )
  `);
  const staffColumns = new Set(
    (database.pragma('table_info(staff)') as { name: string }[]).map(
      ({ name }) => name,
    ),
  );
  const needsWorkingDaysMigration = !staffColumns.has('working_days');
  const hasLegacyEmployment = staffColumns.has('employment');
  const staffMigrations = [
    ['title', "TEXT NOT NULL DEFAULT ''"],
    ['role', 'INTEGER NOT NULL DEFAULT 0'],
    ['departments', "TEXT NOT NULL DEFAULT '[]'"],
    ['start_time', "TEXT NOT NULL DEFAULT '07:00'"],
    ['is_leader', 'INTEGER NOT NULL DEFAULT 0'],
    ['in_orientation', 'INTEGER NOT NULL DEFAULT 0'],
    ['can_take_call', 'INTEGER NOT NULL DEFAULT 0'],
    ['preferred_working_days', "TEXT NOT NULL DEFAULT '[]'"],
    ['working_days', 'INTEGER'],
  ] as const;
  const migrateStaffColumns = database.transaction(() => {
    for (const [column, definition] of staffMigrations) {
      if (!staffColumns.has(column)) {
        database.exec(`ALTER TABLE staff ADD COLUMN ${column} ${definition}`);
      }
    }
    if (needsWorkingDaysMigration) {
      if (hasLegacyEmployment) {
        database.exec(`
          UPDATE staff
          SET role = ${Role.PRN}, working_days = NULL
          WHERE employment = 2;
          UPDATE staff
          SET working_days = CASE employment
            WHEN 1 THEN 3
            ELSE 4
          END
          WHERE employment <> 2;
        `);
      } else {
        database.exec(
          `UPDATE staff SET working_days = 4 WHERE role <> ${Role.PRN}`,
        );
      }
    }
  });
  migrateStaffColumns();
  database.exec(`
    CREATE TABLE IF NOT EXISTS staff_ipc (
      staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      conflict_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      PRIMARY KEY (staff_id, conflict_id),
      CHECK (staff_id <> conflict_id)
    )
  `);
  database.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      working_days TEXT NOT NULL,
      target_nurses INTEGER NOT NULL,
      target_techs INTEGER NOT NULL,
      proc_rooms INTEGER NOT NULL,
      delete_after INTEGER NOT NULL,
      is_dark INTEGER NOT NULL CHECK (is_dark IN (0, 1))
    )
  `);
  database.exec(`
    CREATE TABLE IF NOT EXISTS schedule_segment (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      state TEXT NOT NULL
    )
  `);
  database.exec(`
    CREATE TABLE IF NOT EXISTS weekly_schedule (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      segment_id INTEGER NOT NULL REFERENCES schedule_segment(id) ON DELETE CASCADE,
      week_start TEXT NOT NULL,
      confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
      assignments TEXT NOT NULL,
      UNIQUE (segment_id, week_start)
    )
  `);
  database
    .prepare(
      `INSERT OR IGNORE INTO settings
        (id, working_days, target_nurses, target_techs, proc_rooms, delete_after, is_dark)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      JSON.stringify(DEFAULT_SETTINGS.workingDays),
      DEFAULT_SETTINGS.targetNurses,
      DEFAULT_SETTINGS.targetTechs,
      DEFAULT_SETTINGS.procRooms,
      DEFAULT_SETTINGS.deleteAfter,
      Number(DEFAULT_SETTINGS.isDark),
    );

  ipcMain.handle('staff:list', (): Staff[] => listStaff());
  ipcMain.handle('staff:get', (_event, id: number): Staff | null => {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new TypeError('Invalid staff ID.');
    }
    return getStaff(id);
  });
  ipcMain.handle('staff:create', (_event, staff: unknown): Staff => {
    assertValidStaff(staff);
    return saveStaff(staff);
  });
  ipcMain.handle(
    'staff:update',
    (_event, id: number, staff: unknown): Staff => {
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new TypeError('Invalid staff ID.');
      }
      assertValidStaff(staff);
      return saveStaff(staff, id);
    },
  );
  ipcMain.handle('staff:delete', (_event, id: number): boolean => {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new TypeError('Invalid staff ID.');
    }
    return database.prepare('DELETE FROM staff WHERE id = ?').run(id).changes > 0;
  });

  ipcMain.handle('settings:get', (): Settings => {
    const row = database
      .prepare(
        `SELECT working_days AS workingDays,
                target_nurses AS targetNurses,
                target_techs AS targetTechs,
                proc_rooms AS procRooms,
                delete_after AS deleteAfter,
                is_dark AS isDark
         FROM settings WHERE id = 1`,
      )
      .get() as Omit<Settings, 'workingDays' | 'isDark'> & {
      workingDays: string;
      isDark: number;
    };
    const settings: Settings = {
      ...row,
      workingDays: JSON.parse(row.workingDays) as boolean[],
      isDark: Boolean(row.isDark),
    };

    if (!isSettings(settings)) {
      throw new Error('Stored settings are invalid.');
    }

    return settings;
  });

  ipcMain.handle('settings:save', (_event, settings: unknown): Settings => {
    if (!isSettings(settings)) {
      throw new TypeError('Invalid settings.');
    }

    database
      .prepare(
        `UPDATE settings
         SET working_days = ?, target_nurses = ?, target_techs = ?,
             proc_rooms = ?, delete_after = ?, is_dark = ?
         WHERE id = 1`,
      )
      .run(
        JSON.stringify(settings.workingDays),
        settings.targetNurses,
        settings.targetTechs,
        settings.procRooms,
        settings.deleteAfter,
        Number(settings.isDark),
      );

    return settings;
  });

  ipcMain.handle('segments:list', (): ScheduleSegment[] => listSegments());
  ipcMain.handle(
    'segments:create',
    (_event, state: unknown): ScheduleSegment => {
      assertValidSegmentState(state);
      const result = database
        .prepare(
          `INSERT INTO schedule_segment (start_date, end_date, status, state)
           VALUES (?, ?, 'draft', ?)`,
        )
        .run(state.startDate, state.endDate, JSON.stringify(state));
      const saved = listSegments().find(
        ({ id }) => id === Number(result.lastInsertRowid),
      );
      if (!saved) throw new Error('Unable to load the new schedule draft.');
      return saved;
    },
  );
  ipcMain.handle(
    'segments:save-draft',
    (_event, id: number, state: unknown): ScheduleSegment => {
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new TypeError('Invalid schedule ID.');
      }
      assertValidSegmentState(state);
      const result = database
        .prepare(
          `UPDATE schedule_segment
           SET start_date = ?, end_date = ?, state = ?
           WHERE id = ? AND status = 'draft'`,
        )
        .run(state.startDate, state.endDate, JSON.stringify(state), id);
      if (result.changes === 0) {
        throw new Error('This draft no longer exists or is already confirmed.');
      }
      const saved = listSegments().find((segment) => segment.id === id);
      if (!saved) throw new Error('Unable to load the saved schedule draft.');
      return saved;
    },
  );
  ipcMain.handle(
    'segments:confirm',
    (_event, id: number, state: unknown): ScheduleSegment => {
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new TypeError('Invalid schedule ID.');
      }
      assertValidSegmentState(state);
      const confirmSegment = database.transaction(() => {
        const overlap = database
          .prepare(
            `SELECT id FROM schedule_segment
             WHERE status = 'confirmed' AND id <> ?
               AND start_date <= ? AND end_date >= ?`,
          )
          .get(id, state.endDate, state.startDate);
        if (overlap) {
          throw new Error(
            'This date range overlaps an existing confirmed schedule.',
          );
        }
        const result = database
          .prepare(
            `UPDATE schedule_segment
             SET start_date = ?, end_date = ?, status = 'confirmed', state = ?
             WHERE id = ? AND status = 'draft'`,
          )
          .run(state.startDate, state.endDate, JSON.stringify(state), id);
        if (result.changes === 0) {
          throw new Error(
            'This draft no longer exists or is already confirmed.',
          );
        }
      });
      confirmSegment();
      const saved = listSegments().find((segment) => segment.id === id);
      if (!saved) throw new Error('Unable to load the confirmed schedule.');
      return saved;
    },
  );
  ipcMain.handle(
    'segments:update-confirmed',
    (_event, id: number, state: unknown): ScheduleSegment => {
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new TypeError('Invalid schedule ID.');
      }
      assertValidSegmentState(state);
      const updateSegment = database.transaction(() => {
        const existing = listSegments().find((segment) => segment.id === id);
        if (!existing || existing.status !== 'confirmed') {
          throw new Error('This confirmed schedule could not be found.');
        }
        if (
          state.startDate !== existing.startDate ||
          state.endDate !== existing.endDate
        ) {
          throw new Error('Editing a schedule cannot change its date range.');
        }

        const updatedState: SegmentState = {
          ...existing.state,
          step: 'review',
          shifts: state.shifts,
          ptoDates: state.ptoDates,
          onCall: state.onCall,
          onCallDepartments: state.onCallDepartments,
          weekendOnCall: state.weekendOnCall,
          hasManualEdits: state.hasManualEdits,
        };
        const changedWeekStarts = getChangedWeekStarts(existing, updatedState);
        if (changedWeekStarts.length > 0) {
          const deleteWeeklySchedule = database.prepare(
            `DELETE FROM weekly_schedule
             WHERE segment_id = ? AND week_start = ?`,
          );
          for (const weekStart of changedWeekStarts) {
            deleteWeeklySchedule.run(id, weekStart);
          }
        }

        const result = database
          .prepare(
            `UPDATE schedule_segment SET state = ?
             WHERE id = ? AND status = 'confirmed'`,
          )
          .run(JSON.stringify(updatedState), id);
        if (result.changes === 0) {
          throw new Error('Unable to save the edited schedule.');
        }
      });
      updateSegment();
      const saved = listSegments().find((segment) => segment.id === id);
      if (!saved) throw new Error('Unable to load the edited schedule.');
      return saved;
    },
  );
  ipcMain.handle('segments:delete-draft', (_event, id: number): boolean => {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new TypeError('Invalid schedule ID.');
    }
    return (
      database
        .prepare(
          `DELETE FROM schedule_segment WHERE id = ? AND status = 'draft'`,
        )
        .run(id).changes > 0
    );
  });
  ipcMain.handle('segments:delete', (_event, id: number): boolean => {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new TypeError('Invalid schedule ID.');
    }
    return (
      database.prepare('DELETE FROM schedule_segment WHERE id = ?').run(id)
        .changes > 0
    );
  });

  ipcMain.handle(
    'weekly-schedules:list',
    (_event, segmentId: number): WeeklySchedule[] => {
      if (!Number.isSafeInteger(segmentId) || segmentId < 1) {
        throw new TypeError('Invalid schedule ID.');
      }
      const segment = listSegments().find(({ id }) => id === segmentId);
      if (!segment) throw new Error('This schedule could not be found.');
      const rows = database
        .prepare(
          `SELECT id, segment_id AS segmentId, week_start AS weekStart,
                  confirmed, assignments
           FROM weekly_schedule WHERE segment_id = ? ORDER BY week_start`,
        )
        .all(segmentId) as WeeklyScheduleRow[];
      return rows.map((row) => mapWeeklyScheduleRow(row, segment));
    },
  );
  ipcMain.handle(
    'weekly-schedules:get-or-create',
    (_event, segmentId: number, weekStart: string): WeeklySchedule => {
      if (!Number.isSafeInteger(segmentId) || segmentId < 1) {
        throw new TypeError('Invalid schedule ID.');
      }
      if (!isISODate(weekStart)) {
        throw new TypeError('Invalid week start date.');
      }

      const getOrCreate = database.transaction(() => {
        const segment = listSegments().find(({ id }) => id === segmentId);
        if (!segment || segment.status !== 'confirmed') {
          throw new Error('A confirmed schedule is required to generate a week.');
        }
        const week = getSegmentWeeks(segment).find(
          ({ start }) => start === weekStart,
        );
        if (!week) {
          throw new Error('This week does not belong to the selected schedule.');
        }

        const existing = database
          .prepare(
            `SELECT id, segment_id AS segmentId, week_start AS weekStart,
                    confirmed, assignments
             FROM weekly_schedule WHERE segment_id = ? AND week_start = ?`,
          )
          .get(segmentId, weekStart) as WeeklyScheduleRow | undefined;
        if (existing) {
          if (existing.confirmed) {
            return mapWeeklyScheduleRow(existing, segment);
          }

          const assignments = generateWeeklyAssignments(segment, week.dates);
          database
            .prepare(
              `UPDATE weekly_schedule SET assignments = ?
               WHERE id = ? AND confirmed = 0`,
            )
            .run(JSON.stringify(assignments), existing.id);
          const refreshed = database
            .prepare(
              `SELECT id, segment_id AS segmentId, week_start AS weekStart,
                      confirmed, assignments
               FROM weekly_schedule WHERE id = ?`,
            )
            .get(existing.id) as WeeklyScheduleRow | undefined;
          if (!refreshed) {
            throw new Error('Unable to refresh the generated weekly schedule.');
          }
          return mapWeeklyScheduleRow(refreshed, segment);
        }

        const assignments = generateWeeklyAssignments(segment, week.dates);
        const result = database
          .prepare(
            `INSERT INTO weekly_schedule
               (segment_id, week_start, assignments)
             VALUES (?, ?, ?)`,
          )
          .run(segmentId, weekStart, JSON.stringify(assignments));
        const saved = database
          .prepare(
            `SELECT id, segment_id AS segmentId, week_start AS weekStart,
                    confirmed, assignments
             FROM weekly_schedule WHERE id = ?`,
          )
          .get(Number(result.lastInsertRowid)) as WeeklyScheduleRow | undefined;
        if (!saved) throw new Error('Unable to load the generated weekly schedule.');
        return mapWeeklyScheduleRow(saved, segment);
      });

      return getOrCreate();
    },
  );
  ipcMain.handle(
    'weekly-schedules:save',
    (
      _event,
      id: number,
      assignments: unknown,
      confirmed: boolean,
    ): WeeklySchedule => {
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new TypeError('Invalid weekly schedule ID.');
      }
      if (typeof confirmed !== 'boolean') {
        throw new TypeError('Invalid weekly schedule confirmation state.');
      }
      const row = database
        .prepare(
          `SELECT id, segment_id AS segmentId, week_start AS weekStart,
                  confirmed, assignments
           FROM weekly_schedule WHERE id = ?`,
        )
        .get(id) as WeeklyScheduleRow | undefined;
      if (!row) throw new Error('This weekly schedule could not be found.');
      const segment = listSegments().find(({ id: segmentId }) => segmentId === row.segmentId);
      if (!segment) throw new Error('The parent schedule could not be found.');
      const week = getSegmentWeeks(segment).find(
        ({ start }) => start === row.weekStart,
      );
      if (!week) throw new Error('This weekly schedule is outside its segment.');
      assertValidWeeklyAssignments(assignments, segment, week.dates);

      const result = database
        .prepare(
          `UPDATE weekly_schedule
           SET assignments = ?, confirmed = ?
           WHERE id = ?`,
        )
        .run(JSON.stringify(assignments), Number(confirmed), id);
      if (result.changes === 0) throw new Error('Unable to save the weekly schedule.');
      const saved = database
        .prepare(
          `SELECT id, segment_id AS segmentId, week_start AS weekStart,
                  confirmed, assignments
           FROM weekly_schedule WHERE id = ?`,
        )
        .get(id) as WeeklyScheduleRow | undefined;
      if (!saved) throw new Error('Unable to load the saved weekly schedule.');
      return mapWeeklyScheduleRow(saved, segment);
    },
  );
  ipcMain.handle(
    'schedules:download-pdf',
    async (event, filename: string): Promise<{ canceled: boolean }> => {
      if (typeof filename !== 'string' || filename.trim().length === 0) {
        throw new TypeError('A PDF filename is required.');
      }
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) throw new Error('The application window is unavailable.');
      const safeName = basename(filename).replace(/[^a-zA-Z0-9._ -]/g, '_');
      const { canceled, filePath } = await dialog.showSaveDialog(window, {
        title: 'Download schedule',
        defaultPath: safeName.endsWith('.pdf') ? safeName : `${safeName}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      const pdf = await window.webContents.printToPDF({
        printBackground: true,
        landscape: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: '<div></div>',
      });
      await writeFile(filePath, pdf);
      return { canceled: false };
    },
  );
  ipcMain.handle(
    'schedules:print',
    async (event, segmentId: number, weekStart?: string) => {
      if (!BrowserWindow.fromWebContents(event.sender)) {
        throw new Error('The application window is unavailable.');
      }
      const printWindow = await createSchedulePrintWindow(segmentId, weekStart);
      try {
        await new Promise<void>((resolve, reject) => {
          printWindow.webContents.print(
            { silent: false, printBackground: true },
            (success, failureReason) => {
              if (success) resolve();
              else reject(new Error(failureReason || 'Unable to print the schedule.'));
            },
          );
        });
      } finally {
        printWindow.destroy();
      }
    },
  );
  ipcMain.handle(
    'schedules:export-pdf',
    async (
      event,
      segmentId: number,
      filename: string,
      weekStart?: string,
    ): Promise<{ canceled: boolean }> => {
      if (typeof filename !== 'string' || filename.trim().length === 0) {
        throw new TypeError('A PDF filename is required.');
      }
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      if (!ownerWindow) throw new Error('The application window is unavailable.');
      const safeName = basename(filename).replace(/[^a-zA-Z0-9._ -]/g, '_');
      const { canceled, filePath } = await dialog.showSaveDialog(ownerWindow, {
        title: 'Download schedule',
        defaultPath: safeName.endsWith('.pdf') ? safeName : `${safeName}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return { canceled: true };

      const printWindow = await createSchedulePrintWindow(segmentId, weekStart);
      try {
        const pdf = await printWindow.webContents.printToPDF({
          printBackground: true,
          landscape: true,
          preferCSSPageSize: true,
          displayHeaderFooter: true,
          headerTemplate: '<div></div>',
          footerTemplate: '<div></div>',
        });
        await writeFile(filePath, pdf);
      } finally {
        printWindow.destroy();
      }
      return { canceled: false };
    },
  );

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  database?.close();
});
