import { describe, expect, it } from 'vitest';
import { Role } from '../../../types';
import {
  staffFormSchema,
  type StaffFormData,
} from './util';

const validStaffForm: StaffFormData = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  title: 'Nurse',
  role: Role.Nurse,
  workingDays: 4,
  isProc: true,
  isPacu: false,
  isPreop: false,
  startTime: '07:00',
  preferredWorkingDays: Array.from({ length: 7 }, () => false),
  isLeader: false,
  inOrientation: false,
  canTakeCall: false,
  ipcIds: [],
};

describe('staffFormSchema', () => {
  it('requires names, job title, and at least one department', async () => {
    const invalidStaffForm = {
      ...validStaffForm,
      firstName: '',
      lastName: '',
      title: '',
      isProc: false,
    };

    await expect(
      staffFormSchema.validate(invalidStaffForm, { abortEarly: false }),
    ).rejects.toMatchObject({
      inner: expect.arrayContaining([
        expect.objectContaining({ path: 'firstName' }),
        expect.objectContaining({ path: 'lastName' }),
        expect.objectContaining({ path: 'title' }),
        expect.objectContaining({ path: 'isProc' }),
      ]),
    });
  });

  it('rejects staff who are both leaders and in orientation', async () => {
    await expect(
      staffFormSchema.validate({
        ...validStaffForm,
        isLeader: true,
        inOrientation: true,
      }),
    ).rejects.toMatchObject({
      path: 'isLeader',
      message: "Orientation staff can't be leaders",
    });
  });

  it('accepts a valid staff form', async () => {
    await expect(staffFormSchema.validate(validStaffForm)).resolves.toEqual(
      validStaffForm,
    );
  });

  it('accepts and preserves the can-take-call setting', async () => {
    await expect(
      staffFormSchema.validate({ ...validStaffForm, canTakeCall: true }),
    ).resolves.toMatchObject({ canTakeCall: true });
  });

  it('requires preferred working days to match the selected count or be empty', async () => {
    const fourDays = [false, true, true, true, true, false, false];
    const threeDays = [false, true, true, true, false, false, false];

    await expect(
      staffFormSchema.validate({
        ...validStaffForm,
        preferredWorkingDays: fourDays,
      }),
    ).resolves.toMatchObject({ preferredWorkingDays: fourDays });
    await expect(
      staffFormSchema.validate({
        ...validStaffForm,
        preferredWorkingDays: threeDays,
      }),
    ).rejects.toMatchObject({
      path: 'preferredWorkingDays',
      message: 'Select the same number of preferred days as Working days, or clear them all',
    });
    await expect(
      staffFormSchema.validate({
        ...validStaffForm,
        workingDays: 3,
        preferredWorkingDays: threeDays,
      }),
    ).resolves.toMatchObject({ preferredWorkingDays: threeDays });
  });

  it('requires Working days from one through seven for non-PRN roles', async () => {
    for (const workingDays of [1, 7]) {
      await expect(
        staffFormSchema.validate({ ...validStaffForm, workingDays }),
      ).resolves.toMatchObject({ workingDays });
    }

    for (const workingDays of [0, 8, 2.5, undefined]) {
      await expect(
        staffFormSchema.validate({ ...validStaffForm, workingDays }),
      ).rejects.toThrow();
    }
  });

  it('allows PRN roles to omit Working days', async () => {
    const prnForm = {
      ...validStaffForm,
      role: Role.PRN,
      workingDays: undefined,
    };
    const validated = await staffFormSchema.validate(prnForm);
    expect(validated.role).toBe(Role.PRN);
    expect(validated).not.toHaveProperty('workingDays');
  });

  it('accepts charge nurses without departments', async () => {
    await expect(
      staffFormSchema.validate({
        ...validStaffForm,
        role: Role.ChargeNurse,
        isProc: false,
      }),
    ).resolves.toMatchObject({
      role: Role.ChargeNurse,
      isProc: false,
      isPacu: false,
      isPreop: false,
    });
  });

  it('rejects charge nurses assigned to a department', async () => {
    await expect(
      staffFormSchema.validate({
        ...validStaffForm,
        role: Role.ChargeNurse,
      }),
    ).rejects.toMatchObject({
      path: 'isProc',
      message: 'Charge nurses cannot belong to a department',
    });
  });

  it('accepts start times at any minute', async () => {
    await expect(
      staffFormSchema.validate({ ...validStaffForm, startTime: '07:15' }),
    ).resolves.toMatchObject({ startTime: '07:15' });
  });

  it('rejects invalid start times', async () => {
    await expect(
      staffFormSchema.validate({ ...validStaffForm, startTime: '07:60' }),
    ).rejects.toMatchObject({
      path: 'startTime',
      message: 'Enter a valid time',
    });
  });
});
