import {
  Dept,
  Emp,
  Role,
  type FmlaEntry,
  type SegmentShift,
  type Staff,
} from '../../../types';
import { addDays, cellKey, dayOfWeek, weekIndex } from './engine';

export type WeekendOnCall = {
  weekStart: string;
  staffId: number | null;
};

export type AutoOnCallSchedule = {
  onCall: string[];
  onCallDepartments: Record<string, Dept>;
  weekendOnCall: WeekendOnCall[];
};

export const isOnCallEligible = (person: Staff): boolean =>
  person.canTakeCall === true &&
  !person.inOrientation &&
  person.employment !== Emp.PRN &&
  (person.departments.includes(Dept.PACU) ||
    person.departments.includes(Dept.PROC));

export const isWeekendOnCallEligible = (person: Staff): boolean =>
  isOnCallEligible(person) &&
  person.departments.includes(Dept.PACU) &&
  person.departments.includes(Dept.PROC);

const isOnFmla = (
  staffId: number,
  shifts: SegmentShift[],
  fmlaEntries: FmlaEntry[],
) =>
  fmlaEntries.some((entry) => entry.staffId === staffId && entry.onFmla) ||
  shifts.some((shift) => shift.staffId === staffId && shift.kind === 'fmla');

export const hasWeekendBoundaryLeave = (
  staffId: number,
  weekStart: string,
  shifts: SegmentShift[],
  ptoDates: string[] = [],
  fmlaEntries: FmlaEntry[] = [],
): boolean => {
  const fridayOffset = (5 - dayOfWeek(weekStart) + 7) % 7;
  const friday = addDays(weekStart, fridayOffset);
  const monday = addDays(friday, 3);
  const boundaryDates = new Set([friday, monday]);

  return (
    shifts.some(
      (shift) =>
        shift.staffId === staffId &&
        boundaryDates.has(shift.date) &&
        (shift.kind === 'pto' ||
          shift.kind === 'fmla'),
    ) ||
    [...boundaryDates].some((date) => ptoDates.includes(cellKey(staffId, date))) ||
    fmlaEntries.some(
      (entry) =>
        entry.staffId === staffId &&
        entry.onFmla &&
        [...boundaryDates].some(
          (date) =>
            (entry.startDate === null || date >= entry.startDate) &&
            (entry.endDate === null || date <= entry.endDate),
        ),
    )
  );
};

export const getWeekendOnCallEligibleStaff = (
  staff: Staff[],
  weekStart: string,
  shifts: SegmentShift[],
  ptoDates: string[] = [],
  fmlaEntries: FmlaEntry[] = [],
): Staff[] =>
  staff.filter(
    (person) =>
      isWeekendOnCallEligible(person) &&
      !isOnFmla(person.id, shifts, fmlaEntries) &&
      !hasWeekendBoundaryLeave(
        person.id,
        weekStart,
        shifts,
        ptoDates,
        fmlaEntries,
      ),
  );

export const onCallTarget = (employment: Emp): number =>
  employment === Emp.FullTime ? 5 : employment === Emp.PartTime ? 3 : 0;

export const getAutoOnCallSchedule = (
  staff: Staff[],
  dates: string[],
  shifts: SegmentShift[],
  startDate: string,
  ptoDates: string[] = [],
  fmlaEntries: FmlaEntry[] = [],
): AutoOnCallSchedule => {
  const groupedDates = new Map<number, string[]>();
  for (const date of dates) {
    const week = weekIndex(startDate, date);
    groupedDates.set(week, [...(groupedDates.get(week) ?? []), date]);
  }
  const weeks = [...groupedDates.values()];
  const workKeys = new Set(
    shifts
      .filter((shift) => shift.kind === 'work')
      .map((shift) => cellKey(shift.staffId, shift.date)),
  );
  const onCall: string[] = [];
  const onCallDepartments: Record<string, Dept> = {};
  const orderedStaff = [...staff]
    .filter(
      (person) =>
        isOnCallEligible(person) &&
        !isOnFmla(person.id, shifts, fmlaEntries),
    )
    .sort((a, b) => a.id - b.id);
  const targets = new Map(
    orderedStaff.map((person) => [person.id, onCallTarget(person.employment)]),
  );
  const datesByPerson = new Map<number, Set<string>>();
  const weeksByPerson = new Map<number, Set<number>>();
  const weekendCounts = new Map<number, number>();
  const weekendStaff = new Set<number>();
  const weekendOnCall = weeks.map((weekDates, index) => {
    const availableStaff = getWeekendOnCallEligibleStaff(
      orderedStaff,
      weekDates[0],
      shifts,
      ptoDates,
      fmlaEntries,
    )
      .filter((person) => {
        const assignedShifts =
          (weekendCounts.get(person.id) ?? 0) +
          (datesByPerson.get(person.id)?.size ?? 0);
        return (
          !weekendStaff.has(person.id) &&
          assignedShifts + 2 <=
            (targets.get(person.id) ?? 0)
        );
      })
      .sort((a, b) => {
        const aTarget = targets.get(a.id) ?? 1;
        const bTarget = targets.get(b.id) ?? 1;
        const aRatio =
          ((weekendCounts.get(a.id) ?? 0) +
            (datesByPerson.get(a.id)?.size ?? 0)) /
          aTarget;
        const bRatio =
          ((weekendCounts.get(b.id) ?? 0) +
            (datesByPerson.get(b.id)?.size ?? 0)) /
          bTarget;
        return (
          aRatio - bRatio ||
          ((a.id * 31 + index * 17) % 997) -
            ((b.id * 31 + index * 17) % 997)
        );
      });
    const person = availableStaff[0];
    if (person) {
      weekendStaff.add(person.id);
      weekendCounts.set(person.id, (weekendCounts.get(person.id) ?? 0) + 2);
    }
    return {
      weekStart: weekDates[0],
      staffId: person?.id ?? null,
    };
  });

  const assign = (
    person: Staff,
    date: string,
    department: Dept.PACU | Dept.PROC,
  ) => {
    const key = cellKey(person.id, date);
    onCall.push(key);
    onCallDepartments[key] = department;
    const assignedDates = datesByPerson.get(person.id) ?? new Set<string>();
    assignedDates.add(date);
    datesByPerson.set(person.id, assignedDates);
    const assignedWeeks = weeksByPerson.get(person.id) ?? new Set<number>();
    assignedWeeks.add(weekIndex(startDate, date));
    weeksByPerson.set(person.id, assignedWeeks);
  };

  const getCandidates = (
    date: string,
    department: Dept.PACU | Dept.PROC,
    role: Role.Nurse | Role.Tech,
  ): Staff[] =>
    orderedStaff
      .filter((person) => {
        const target = targets.get(person.id) ?? 0;
        const assignedDates = datesByPerson.get(person.id);
        const totalAssigned =
          (assignedDates?.size ?? 0) + (weekendCounts.get(person.id) ?? 0);
        return (
          target > totalAssigned &&
          !assignedDates?.has(date) &&
          workKeys.has(cellKey(person.id, date)) &&
          person.role === role &&
          person.departments.includes(department)
        );
      })
      .sort((a, b) => {
        const aCount = datesByPerson.get(a.id)?.size ?? 0;
        const bCount = datesByPerson.get(b.id)?.size ?? 0;
        const balance =
          aCount / (targets.get(a.id) ?? 1) -
          bCount / (targets.get(b.id) ?? 1);
        if (balance !== 0) return balance;
        const currentWeek = weekIndex(startDate, date);
        const aWeek = weeksByPerson.get(a.id)?.has(currentWeek) ? 1 : 0;
        const bWeek = weeksByPerson.get(b.id)?.has(currentWeek) ? 1 : 0;
        return (
          aWeek - bWeek ||
          ((a.id * 31 + currentWeek * 17) % 997) -
            ((b.id * 31 + currentWeek * 17) % 997)
        );
      });

  const choosePerson = (
    date: string,
    department: Dept.PACU | Dept.PROC,
    role: Role.Nurse | Role.Tech,
  ): Staff | undefined => getCandidates(date, department, role)[0];

  for (const date of dates) {
    const nurseSlots: Array<{
      department: Dept.PACU | Dept.PROC;
      role: Role.Nurse;
    }> = [
      { department: Dept.PROC, role: Role.Nurse },
      { department: Dept.PACU, role: Role.Nurse },
    ];
    nurseSlots.sort(
      (a, b) =>
        getCandidates(date, a.department, a.role).length -
        getCandidates(date, b.department, b.role).length,
    );
    for (const { department, role } of nurseSlots) {
      const person = choosePerson(date, department, role);
      if (person) assign(person, date, department);
    }
    const tech = choosePerson(date, Dept.PROC, Role.Tech);
    if (tech) assign(tech, date, Dept.PROC);
  }

  return { onCall, onCallDepartments, weekendOnCall };
};
