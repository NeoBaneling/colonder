export enum Role {
  Nurse,
  Tech,
  ChargeNurse,
}

export enum Emp {
  FullTime,
  PartTime,
  PRN,
}

export enum Dept {
  PACU,
  PROC,
  PRE,
}

export interface Staff {
  id: number;
  firstName: string;
  lastName: string;
  title: string;
  role: Role;
  employment: Emp;
  departments: Dept[];
  /* format HH:MM */
  startTime: string;
  preferredWorkingDays?: boolean[];
  isLeader: boolean;
  inOrientation: boolean;
  canTakeCall?: boolean;
  ipcIds: number[];
}

export const sortStaffByDepartment = <
  T extends Pick<
    Staff,
    'firstName' | 'lastName' | 'id' | 'role' | 'employment'
  >,
>(
  staff: T[],
): T[] =>
  [...staff].sort((a, b) => {
    const category = (person: T) =>
      person.role === Role.ChargeNurse
        ? 0
        : person.employment === Emp.PRN
          ? 2
          : person.role === Role.Nurse
            ? 1
            : 3;
    return (
      category(a) - category(b) ||
      a.firstName.localeCompare(b.firstName) ||
      a.lastName.localeCompare(b.lastName) ||
      a.id - b.id
    );
  });

export interface Settings {
  workingDays: boolean[];
  targetNurses: number;
  targetTechs: number;
  procRooms: number;
  deleteAfter: number;
  isDark: boolean;
}

export type SegmentStep = 'start-date' | 'fmla' | 'pto' | 'prn' | 'review';

export type SegmentWarning = {
  code:
    | 'DAY_UNDER_TARGET'
    | 'STAFF_SHORT_OF_DAYS'
    | 'IPC_SAME_DAY'
    | 'LEADER_COVERAGE_GAP'
    | 'CHARGE_COVERAGE_GAP'
    | 'ONCALL_MULTIPLE';
  message: string;
  date?: string;
  staffId?: number;
};

export type SegmentShift = {
  staffId: number;
  date: string;
  kind: 'work' | 'pto' | 'fmla';
  countsTowardTargets: boolean;
};

export type FmlaEntry = {
  staffId: number;
  onFmla: boolean;
  startDate: string | null;
  endDate: string | null;
  rolledOver: boolean;
};

export interface SegmentState {
  step: SegmentStep;
  startDate: string;
  endDate: string;
  fmlaEntries: FmlaEntry[];
  ptoDates: string[];
  prnDates: string[];
  shifts: SegmentShift[];
  onCall: string[];
  onCallDepartments?: Record<string, Dept>;
  weekendOnCall?: Array<{ weekStart: string; staffId: number | null }>;
  onCallManuallyEdited?: boolean;
  onCallAutoApplied?: boolean;
  staffSnapshot: Staff[];
  settingsSnapshot: Settings;
  seed: number;
  hasManualEdits: boolean;
}

export interface ScheduleSegment {
  id: number;
  startDate: string;
  endDate: string;
  status: 'draft' | 'confirmed';
  createdAt: string;
  state: SegmentState;
}

export interface WeeklyAssignment {
  date: string;
  staffId: number;
  department: Dept | 'CHARGE';
  room: number | null;
  startTime: string;
}

export interface WeeklySchedule {
  id: number;
  segmentId: number;
  weekStart: string;
  confirmed: boolean;
  assignments: WeeklyAssignment[];
}

export const DEFAULT_SETTINGS: Settings = {
  workingDays: [false, true, true, true, true, true, false],
  targetNurses: 13,
  targetTechs: 5,
  procRooms: 4,
  deleteAfter: 18,
  isDark: false,
};

export const isSettings = (value: unknown): value is Settings => {
  if (typeof value !== 'object' || value === null) return false;

  const settings = value as Record<string, unknown>;
  return (
    Array.isArray(settings.workingDays) &&
    settings.workingDays.length === 7 &&
    settings.workingDays.every((day) => typeof day === 'boolean') &&
    Number.isInteger(settings.targetNurses) &&
    Number.isInteger(settings.targetTechs) &&
    Number.isInteger(settings.procRooms) &&
    Number.isInteger(settings.deleteAfter) &&
    typeof settings.isDark === 'boolean'
  );
};
