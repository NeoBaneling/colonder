import { describe, expect, it } from 'vitest';
import { Dept, Emp, Role, type SegmentShift, type Staff } from '../../../types';
import { getSegmentDates } from './engine';
import {
  getWeekendOnCallEligibleStaff,
  getAutoOnCallSchedule,
  hasWeekendBoundaryLeave,
  isOnCallEligible,
  isWeekendOnCallEligible,
  onCallTarget,
} from './onCall';

const staffMember = (
  id: number,
  employment: Emp,
  departments: Dept[],
  overrides: Partial<Staff> = {},
): Staff => ({
  id,
  firstName: `Staff${id}`,
  lastName: 'Member',
  title: 'RN',
  role: Role.Nurse,
  employment,
  departments,
  startTime: '07:00',
  isLeader: false,
  inOrientation: false,
  canTakeCall: true,
  ipcIds: [],
  ...overrides,
});

describe('on-call schedule helpers', () => {
  const startDate = '2026-10-05';
  const dates = getSegmentDates(startDate, [
    false,
    true,
    true,
    true,
    true,
    true,
    false,
  ]);
  const shiftsFor = (people: Staff[]): SegmentShift[] =>
    people.flatMap((person) =>
      dates.map((date) => ({
        staffId: person.id,
        date,
        kind: 'work' as const,
        countsTowardTargets: true,
      })),
    );

  it('applies five full-time and three part-time call shifts', () => {
    const fullTime = staffMember(1, Emp.FullTime, [Dept.PACU, Dept.PROC]);
    const pacuNurse = staffMember(2, Emp.FullTime, [Dept.PACU]);
    const procNurse = staffMember(3, Emp.FullTime, [Dept.PROC]);
    const additionalPacuNurse = staffMember(4, Emp.FullTime, [Dept.PACU]);
    const additionalProcNurse = staffMember(5, Emp.FullTime, [Dept.PROC]);
    const partTime = staffMember(6, Emp.PartTime, [Dept.PROC], {
      role: Role.Tech,
    });
    const procTech = staffMember(7, Emp.FullTime, [Dept.PROC], {
      role: Role.Tech,
    });
    const people = [
      fullTime,
      pacuNurse,
      procNurse,
      additionalPacuNurse,
      additionalProcNurse,
      partTime,
      procTech,
    ];
    const workDates = dates.slice(0, 8);
    const assignments = getAutoOnCallSchedule(
      people,
      workDates,
      shiftsFor(people).filter((shift) => workDates.includes(shift.date)),
      startDate,
    );
    const countFor = (id: number) =>
      assignments.onCall.filter((key) => key.startsWith(`${id}:`)).length +
      assignments.weekendOnCall.filter((entry) => entry.staffId === id).length *
        2;

    expect(countFor(fullTime.id)).toBe(5);
    expect(countFor(partTime.id)).toBe(3);
    expect(onCallTarget(Emp.FullTime)).toBe(5);
    expect(onCallTarget(Emp.PartTime)).toBe(3);
  });

  it('assigns one PROC nurse, one PROC tech, and one PACU nurse each day', () => {
    const nurses = Array.from({ length: 15 }, (_, index) =>
      staffMember(index + 1, Emp.FullTime, [Dept.PACU, Dept.PROC]),
    );
    const techs = Array.from({ length: 6 }, (_, index) =>
      staffMember(index + 16, Emp.FullTime, [Dept.PROC], {
        role: Role.Tech,
      }),
    );
    const people = [...nurses, ...techs];
    const assignments = getAutoOnCallSchedule(
      people,
      dates,
      shiftsFor(people),
      startDate,
    );

    for (const date of dates) {
      const dailyAssignments = assignments.onCall
        .filter((key) => key.endsWith(`:${date}`))
        .map((key) => {
          const staffId = Number(key.slice(0, key.indexOf(':')));
          return {
            department: assignments.onCallDepartments[key],
            person: people.find((person) => person.id === staffId)!,
          };
        });
      expect(dailyAssignments).toHaveLength(3);
      expect(
        dailyAssignments.filter(
          ({ department, person }) =>
            department === Dept.PROC && person.role === Role.Nurse,
        ),
      ).toHaveLength(1);
      expect(
        dailyAssignments.filter(
          ({ department, person }) =>
            department === Dept.PROC && person.role === Role.Tech,
        ),
      ).toHaveLength(1);
      expect(
        dailyAssignments.filter(
          ({ department, person }) =>
            department === Dept.PACU && person.role === Role.Nurse,
        ),
      ).toHaveLength(1);
    }
    for (const person of techs) {
      expect(
        assignments.onCall.filter((key) => key.startsWith(`${person.id}:`)),
      ).toHaveLength(5);
    }
    const weekendStaffIds = assignments.weekendOnCall
      .map((assignment) => assignment.staffId)
      .filter((staffId): staffId is number => staffId !== null);
    expect(new Set(weekendStaffIds).size).toBe(weekendStaffIds.length);
    expect(weekendStaffIds).toHaveLength(6);
    expect(
      weekendStaffIds.every((staffId) =>
        people
          .find((person) => person.id === staffId)
          ?.departments.includes(Dept.PACU) &&
        people
          .find((person) => person.id === staffId)
          ?.departments.includes(Dept.PROC),
      ),
    ).toBe(true);
  });

  it('reserves a dual-trained nurse for the scarcer daily role', () => {
    const dualNurse = staffMember(1, Emp.FullTime, [Dept.PACU, Dept.PROC]);
    const procNurse = staffMember(2, Emp.FullTime, [Dept.PROC]);
    const procTech = staffMember(3, Emp.FullTime, [Dept.PROC], {
      role: Role.Tech,
    });
    const people = [dualNurse, procNurse, procTech];
    const workDate = dates[0];
    const assignments = getAutoOnCallSchedule(
      people,
      [workDate],
      shiftsFor(people).filter((shift) => shift.date === workDate),
      startDate,
    );

    expect(assignments.onCall).toHaveLength(3);
    expect(
      assignments.onCallDepartments[`${dualNurse.id}:${workDate}`],
    ).toBe(Dept.PACU);
    expect(
      assignments.onCallDepartments[`${procNurse.id}:${workDate}`],
    ).toBe(Dept.PROC);
    expect(
      assignments.onCallDepartments[`${procTech.id}:${workDate}`],
    ).toBe(Dept.PROC);
  });

  it('counts one weekend as two days toward the part-time target', () => {
    const partTime = staffMember(
      1,
      Emp.PartTime,
      [Dept.PACU, Dept.PROC],
    );
    const assignments = getAutoOnCallSchedule(
      [partTime],
      dates,
      shiftsFor([partTime]),
      startDate,
    );
    const weekendAssignments = assignments.weekendOnCall.filter(
      (entry) => entry.staffId === partTime.id,
    ).length;
    const weekdayAssignments = assignments.onCall.filter((key) =>
      key.startsWith(`${partTime.id}:`),
    ).length;

    expect(weekendAssignments).toBe(1);
    expect(weekdayAssignments).toBe(1);
    expect(weekendAssignments * 2 + weekdayAssignments).toBe(
      onCallTarget(Emp.PartTime),
    );
  });

  it('excludes staff with PTO or FMLA on a weekend boundary from auto weekend assignments', () => {
    const person = staffMember(
      1,
      Emp.FullTime,
      [Dept.PACU, Dept.PROC],
    );
    const shifts = shiftsFor([person]).map((shift) =>
      shift.date === dates[4]
        ? { ...shift, kind: 'pto' as const }
        : shift.date === dates[10]
          ? { ...shift, kind: 'fmla' as const }
          : shift,
    );
    const assignments = getAutoOnCallSchedule(
      [person],
      dates,
      shifts,
      startDate,
    );

    expect(
      assignments.weekendOnCall.find((entry) => entry.weekStart === dates[0])
        ?.staffId,
    ).toBeNull();
    expect(
      assignments.weekendOnCall.find((entry) => entry.weekStart === dates[5])
        ?.staffId,
    ).toBeNull();
  });

  it('excludes a fully rolled-over FMLA employee from all OC assignments', () => {
    const person = staffMember(
      1,
      Emp.FullTime,
      [Dept.PACU, Dept.PROC],
    );
    const fmlaEntries = [{
      staffId: person.id,
      onFmla: true,
      startDate: '2026-09-01',
      endDate: null,
      rolledOver: true,
    }];
    const fmlaShifts: SegmentShift[] = dates.map((date) => ({
      staffId: person.id,
      date,
      kind: 'fmla',
      countsTowardTargets: false,
    }));
    const assignments = getAutoOnCallSchedule(
      [person],
      dates,
      fmlaShifts,
      startDate,
      [],
      fmlaEntries,
    );

    expect(
      assignments.weekendOnCall.every(
        (assignment) => assignment.staffId !== person.id,
      ),
    ).toBe(true);
    expect(assignments.onCall).toEqual([]);
    expect(
      getWeekendOnCallEligibleStaff(
        [person],
        dates[0],
        fmlaShifts,
        [],
        fmlaEntries,
      ),
    ).toEqual([]);
  });

  it('excludes newly started FMLA staff from all on-call assignments', () => {
    const person = staffMember(
      1,
      Emp.FullTime,
      [Dept.PACU, Dept.PROC],
    );
    const assignments = getAutoOnCallSchedule(
      [person],
      dates,
      shiftsFor([person]),
      startDate,
      [],
      [{
        staffId: person.id,
        onFmla: true,
        startDate: dates[0],
        endDate: null,
        rolledOver: false,
      }],
    );

    expect(assignments.onCall).toEqual([]);
    expect(
      assignments.weekendOnCall.every(
        (assignment) => assignment.staffId === null,
      ),
    ).toBe(true);
  });

  it('filters weekend picker staff with leave on either adjacent Friday or Monday', () => {
    const ptoPerson = staffMember(
      1,
      Emp.FullTime,
      [Dept.PACU, Dept.PROC],
    );
    const fmlaPerson = staffMember(
      2,
      Emp.FullTime,
      [Dept.PACU, Dept.PROC],
    );
    const staff = [ptoPerson, fmlaPerson];
    const shifts = shiftsFor(staff);
    const ptoDates = [`${ptoPerson.id}:${dates[4]}`];
    const fmlaEntries = [{
      staffId: fmlaPerson.id,
      onFmla: true,
      startDate: dates[5],
      endDate: dates[5],
      rolledOver: false,
    }];

    expect(
      getWeekendOnCallEligibleStaff(
        staff,
        dates[0],
        shifts,
        ptoDates,
        fmlaEntries,
      ),
    ).toEqual([]);
    expect(
      hasWeekendBoundaryLeave(
        ptoPerson.id,
        dates[0],
        shifts,
        ptoDates,
        fmlaEntries,
      ),
    ).toBe(true);
    expect(
      hasWeekendBoundaryLeave(
        fmlaPerson.id,
        dates[0],
        shifts,
        ptoDates,
        fmlaEntries,
      ),
    ).toBe(true);
  });

  it('assigns trained roles and excludes ineligible staff', () => {
    const pacuOnly = staffMember(1, Emp.FullTime, [Dept.PACU]);
    const procOnly = staffMember(2, Emp.FullTime, [Dept.PROC]);
    const dualTrained = staffMember(3, Emp.FullTime, [Dept.PACU, Dept.PROC]);
    const orientation = staffMember(4, Emp.FullTime, [Dept.PACU], {
      inOrientation: true,
    });
    const untrained = staffMember(5, Emp.FullTime, [Dept.PRE]);
    const prn = staffMember(6, Emp.PRN, [Dept.PACU, Dept.PROC]);
    const optedOut = staffMember(7, Emp.FullTime, [Dept.PACU], {
      canTakeCall: false,
    });
    const notOptedIn = staffMember(8, Emp.FullTime, [Dept.PACU], {
      canTakeCall: undefined,
    });
    const people = [
      pacuOnly,
      procOnly,
      dualTrained,
      orientation,
      untrained,
      prn,
      optedOut,
      notOptedIn,
    ];
    const assignments = getAutoOnCallSchedule(
      people,
      dates,
      shiftsFor(people),
      startDate,
    );

    expect(isOnCallEligible(pacuOnly)).toBe(true);
    expect(isOnCallEligible(orientation)).toBe(false);
    expect(isOnCallEligible(untrained)).toBe(false);
    expect(isOnCallEligible(prn)).toBe(false);
    expect(isOnCallEligible(optedOut)).toBe(false);
    expect(isOnCallEligible(notOptedIn)).toBe(false);
    expect(isWeekendOnCallEligible(pacuOnly)).toBe(false);
    expect(isWeekendOnCallEligible(dualTrained)).toBe(true);
    const pacuKey = assignments.onCall.find((key) =>
      key.startsWith(`${pacuOnly.id}:`),
    )!;
    const procKey = assignments.onCall.find((key) =>
      key.startsWith(`${procOnly.id}:`),
    )!;
    expect(assignments.onCallDepartments[pacuKey]).toBe(Dept.PACU);
    expect(assignments.onCallDepartments[procKey]).toBe(Dept.PROC);

    const dualCalls = assignments.onCall
      .filter((key) => key.startsWith(`${dualTrained.id}:`))
      .map((key) => assignments.onCallDepartments[key]);
    expect(dualCalls.length).toBeLessThanOrEqual(5);
    expect(dualCalls).toContain(Dept.PACU);
    expect(dualCalls).toContain(Dept.PROC);
    expect(
      assignments.onCall.some((key) => key.startsWith(`${orientation.id}:`)),
    ).toBe(false);
    expect(
      assignments.onCall.some((key) => key.startsWith(`${untrained.id}:`)),
    ).toBe(false);
    expect(
      assignments.onCall.some((key) => key.startsWith(`${notOptedIn.id}:`)),
    ).toBe(false);
    expect(assignments.weekendOnCall).toHaveLength(6);
    expect(
      assignments.weekendOnCall.filter(
        (assignment) => assignment.staffId === dualTrained.id,
      ),
    ).toHaveLength(1);
    expect(
      assignments.onCall.filter((key) =>
        key.startsWith(`${dualTrained.id}:`),
      ).length +
        assignments.weekendOnCall.filter(
          (assignment) => assignment.staffId === dualTrained.id,
        ).length *
          2,
    ).toBe(5);
    const dualCallDates = assignments.onCall
      .filter((key) => key.startsWith(`${dualTrained.id}:`))
      .map((key) => key.slice(key.indexOf(':') + 1));
    expect(new Set(dualCallDates).size).toBe(dualCallDates.length);
  });

  it('does not assign OC on a date without a generated work shift', () => {
    const person = staffMember(1, Emp.FullTime, [Dept.PACU]);
    const shifts = shiftsFor([person]).filter(
      (shift) => shift.date !== dates[0],
    );
    const assignments = getAutoOnCallSchedule(
      [person],
      dates,
      shifts,
      startDate,
    );

    expect(assignments.onCall).not.toContain(`${person.id}:${dates[0]}`);
    expect(assignments.onCall).toHaveLength(5);
  });
});
