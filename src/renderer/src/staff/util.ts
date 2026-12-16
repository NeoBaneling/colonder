import * as yup from 'yup';
import { Dept, Role, Staff } from '../../../types';

export type StaffFormData = Omit<Staff, 'id' | 'departments'> & {
  id?: number;
  isProc: boolean;
  isPacu: boolean;
  isPreop: boolean;
  preferredWorkingDays: boolean[];
};

export const staffFormSchema = yup
  .object({
    id: yup.number().integer().positive().optional(),
    firstName: yup.string().required('First name is required'),
    lastName: yup.string().required('Last name is required'),
    title: yup.string().required('Job title is required'),
    role: yup
      .number()
      .oneOf([Role.Nurse, Role.PRN, Role.Tech, Role.ChargeNurse])
      .required(),
    workingDays: yup
      .number()
      .integer()
      .min(1)
      .max(7)
      .when('role', {
        is: Role.PRN,
        then: (schema) => schema.optional(),
        otherwise: (schema) => schema.required('Working days is required'),
      }),
    isProc: yup.boolean().required(),
    isPacu: yup.boolean().required(),
    isPreop: yup.boolean().required(),
    startTime: yup
      .string()
      .matches(
        /^(?:[01]\d|2[0-3]):[0-5]\d$/,
        'Enter a valid time',
      )
      .required(),
    preferredWorkingDays: yup
      .array()
      .of(yup.boolean().required())
      .length(7)
      .required(),
    isLeader: yup.boolean().required(),
    inOrientation: yup.boolean().required(),
    canTakeCall: yup.boolean().required(),
    ipcIds: yup.array().of(yup.number().integer().required()).required(),
  })
  .test(
    'preferred-working-days-count',
    'Preferred working days must match Working days or be empty',
    function (values) {
      if (values?.role === Role.PRN) return true;
      const selectedDays =
        values?.preferredWorkingDays?.filter(Boolean).length ?? 0;
      if (
        selectedDays === 0 ||
        selectedDays === values?.workingDays
      ) {
        return true;
      }
      return this.createError({
        path: 'preferredWorkingDays',
        message: 'Select the same number of preferred days as Working days, or clear them all',
      });
    },
  )
  .test(
    'at-least-one-department',
    'Select at least one department',
    function (values) {
      if (values?.role === Role.ChargeNurse) {
        if (values.isProc || values.isPacu || values.isPreop) {
          return this.createError({
            path: 'isProc',
            message: 'Charge nurses cannot belong to a department',
          });
        }
        return true;
      }
      if (values?.isProc || values?.isPacu || values?.isPreop) return true;
      return this.createError({ path: 'isProc' });
    },
  )
  .test(
    'leader-not-in-orientation',
    "Orientation staff can't be leaders",
    function (values) {
      if (!values?.isLeader || !values.inOrientation) return true;
      return this.createError({ path: 'isLeader' });
    },
  );

export const staffToForm = (staff: Staff): StaffFormData => {
  const depts = staff.departments;

  return {
    ...staff,
    canTakeCall: staff.canTakeCall ?? false,
    preferredWorkingDays:
      staff.preferredWorkingDays ?? Array.from({ length: 7 }, () => false),
    isProc: depts.includes(Dept.PROC),
    isPacu: depts.includes(Dept.PACU),
    isPreop: depts.includes(Dept.PRE),
  };
};

export const formToStaff = (form: StaffFormData): Omit<Staff, 'id'> => {
  const departments: Dept[] = [];

  if (form.isProc) departments.push(Dept.PROC);
  if (form.isPacu) departments.push(Dept.PACU);
  if (form.isPreop) departments.push(Dept.PRE);

  return {
    firstName: form.firstName,
    lastName: form.lastName,
    title: form.title,
    role: form.role,
    ...(form.workingDays !== undefined
      ? { workingDays: form.workingDays }
      : {}),
    departments,
    startTime: form.startTime,
    ...(form.preferredWorkingDays.some(Boolean)
      ? { preferredWorkingDays: form.preferredWorkingDays }
      : {}),
    isLeader: form.isLeader,
    inOrientation: form.inOrientation,
    canTakeCall: form.canTakeCall,
    ipcIds: form.ipcIds,
  };
};
