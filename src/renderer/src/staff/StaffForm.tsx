import { useEffect, useState, type ChangeEvent } from 'react';
import { Field, Form, Formik } from 'formik';
import { useNavigate, useParams } from 'react-router';
import { Role, type Staff } from '../../../types';
import { Button } from '../inputs/Button';
import { TextField } from '../inputs/TextField';
import { Toggle } from '../inputs/Toggle';
import { Dialog } from '../layout/Dialog';
import { PageContent } from '../layout/PageContent';
import { useToast } from '../layout/Toast';
import { IpcField } from './IpcField';
import { DayControl } from '../settings/DayControl';
import {
  formToStaff,
  staffFormSchema,
  staffToForm,
  type StaffFormData,
} from './util';

const emptyStaff: StaffFormData = {
  firstName: '',
  lastName: '',
  title: '',
  role: Role.Nurse,
  workingDays: 4,
  isProc: false,
  isPacu: false,
  isPreop: false,
  startTime: '07:00',
  preferredWorkingDays: Array.from({ length: 7 }, () => false),
  isLeader: false,
  inOrientation: false,
  canTakeCall: false,
  ipcIds: [],
};

const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const StaffForm = () => {
  const { staffId } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const isNew = staffId === 'new';
  const [staff, setStaff] = useState<Staff | null>(null);
  const [staffList, setStaffList] = useState<Staff[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showDelModal, setShowDelModal] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    const id = Number(staffId);
    setLoadError(null);
    setStaff(null);
    setStaffList(null);

    if (!isNew && (!Number.isSafeInteger(id) || id < 1)) {
      setLoadError('Invalid staff ID.');
      return () => {
        isMounted = false;
      };
    }

    Promise.all([
      window.staff.list(),
      isNew ? Promise.resolve(null) : window.staff.get(id),
    ])
      .then(([staffMembers, staffMember]) => {
        if (!isMounted) return;
        setStaffList(staffMembers);
        setStaff(staffMember);
        if (!isNew && !staffMember) {
          setLoadError('This staff member could not be found.');
        }
      })
      .catch((error: unknown) => {
        if (isMounted) {
          setLoadError(
            error instanceof Error ? error.message : 'Unable to load staff.',
          );
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isNew, staffId]);

  const staffNames =
    staffList
      ?.filter((member) => member.id !== staff?.id)
      .map((member) => ({
        id: member.id,
        name: `${member.firstName} ${member.lastName}`,
      })) ?? [];
  const initialValues = staff ? staffToForm(staff) : emptyStaff;

  const handleDelete = async () => {
    if (!staff) return;

    try {
      const deleted = await window.staff.delete(staff.id);
      if (!deleted) throw new Error('This staff member no longer exists.');
      toast.success(
        'Staff removed',
        `${staff.firstName} ${staff.lastName} is no longer on the staff list.`,
      );
      navigate('/staff', { replace: true });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unable to delete staff.';
      setDeleteError(message);
      toast.failure("Couldn't delete staff", message);
    }
  };

  return (
    <>
      <PageContent
        title={
          staff
            ? `${staff.firstName} ${staff.lastName}`
            : isNew
              ? 'Add Staff'
              : 'Edit Staff'
        }
        actions={
          staff
            ? [
                {
                  ariaLabel: 'Delete staff',
                  icon: 'bi-trash',
                  onClick: () => {
                    setDeleteError(null);
                    setShowDelModal(true);
                  },
                  variant: 'outlined',
                  className:
                    'bg-white border-cherry-600 text-cherry-600 hover:bg-cherry-100 active:bg-cherry-600 active:text-cherry-100',
                },
              ]
            : []
        }
        canReturn
      >
        {loadError ? (
          <p role='alert'>Unable to load staff: {loadError}</p>
        ) : staffList === null || (!isNew && !staff) ? (
          <p role='status'>Loading staff…</p>
        ) : (
          <Formik
            initialValues={initialValues}
            validationSchema={staffFormSchema}
            validateOnBlur
            validateOnChange={false}
            validateOnMount
            onSubmit={async (values, { setStatus }) => {
              try {
                if (staff) {
                  await window.staff.update(staff.id, formToStaff(values));
                } else {
                  await window.staff.create(formToStaff(values));
                }
                toast.success('Staff saved', 'All clear, no blockages.');
                navigate('/staff');
              } catch (error) {
                const message =
                  error instanceof Error
                    ? error.message
                    : 'Unable to save staff.';
                setStatus(message);
                toast.failure("Couldn't save staff", message);
              }
            }}
          >
            {({
              errors,
              isSubmitting,
              isValid,
              isValidating,
              setFieldValue,
              setFieldTouched,
              setValues,
              values,
              status,
              touched,
            }) => (
              <Form>
                <div className='card w-3/4 gap-3.5'>
                  <div className='flex flex-row space-between gap-6'>
                    <TextField
                      name='firstName'
                      label='First name'
                      reserveErrorSpace
                    />
                    <TextField
                      name='lastName'
                      label='Last name'
                      reserveErrorSpace
                    />
                  </div>
                  <div className='flex flex-row space-between gap-6'>
                    <TextField
                      name='title'
                      label='Job title'
                      reserveErrorSpace
                    />
                    <div className='flex flex-1 flex-col gap-2'>
                      <label htmlFor='role'>Role</label>
                      <Field
                        as='select'
                        id='role'
                        aria-label='Role'
                        name='role'
                        onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                          const role = Number(
                            event.currentTarget.value,
                          ) as Role;
                          const wasPrn = values.role === Role.PRN;
                          void setValues(
                            {
                              ...values,
                              role,
                              workingDays:
                                role === Role.PRN
                                  ? undefined
                                  : wasPrn
                                    ? 4
                                    : values.workingDays,
                              ...(role === Role.ChargeNurse
                                ? {
                                    isProc: false,
                                    isPacu: false,
                                    isPreop: false,
                                  }
                                : {}),
                            },
                            true,
                          );
                        }}
                      >
                        <option value={Role.Nurse}>Nurse</option>
                        <option value={Role.PRN}>PRN</option>
                        <option value={Role.Tech}>Tech</option>
                        <option value={Role.ChargeNurse}>Charge Nurse</option>
                      </Field>
                    </div>
                  </div>
                  <div className='flex flex-row space-between gap-6'>
                    <TextField
                      name='startTime'
                      label='Preferred start time'
                      type='time'
                    />
                  </div>
                  <div className='flex flex-row space-between gap-6'>
                    <div className='flex flex-1 flex-col gap-2'>
                      <label>Departments trained</label>
                      <div
                        className={`flex flex-row gap-2 ${values.role === Role.ChargeNurse ? 'staff-departments-disabled' : ''}`}
                      >
                        <Toggle
                          name='isProc'
                          label='PROC'
                          disabled={values.role === Role.ChargeNurse}
                          validateOnChange
                        />
                        <label>PROC</label>
                      </div>
                      <div
                        className={`flex flex-row gap-2 ${values.role === Role.ChargeNurse ? 'staff-departments-disabled' : ''}`}
                      >
                        <Toggle
                          name='isPacu'
                          label='PACU'
                          disabled={values.role === Role.ChargeNurse}
                          validateOnChange
                        />
                        <label>PACU</label>
                      </div>
                      <div
                        className={`flex flex-row gap-2 ${values.role === Role.ChargeNurse ? 'staff-departments-disabled' : ''}`}
                      >
                        <Toggle
                          name='isPreop'
                          label='PRE'
                          disabled={values.role === Role.ChargeNurse}
                          validateOnChange
                        />
                        <label>PRE</label>
                      </div>
                      <p
                        className='min-h-4 text-xs text-cherry-600'
                        role={
                          (touched.isProc ||
                            touched.isPacu ||
                            touched.isPreop) &&
                          errors.isProc
                            ? 'alert'
                            : undefined
                        }
                        aria-live='polite'
                      >
                        {(touched.isProc ||
                          touched.isPacu ||
                          touched.isPreop) &&
                        typeof errors.isProc === 'string'
                          ? errors.isProc
                          : ' '}
                      </p>
                    </div>
                    <div className='flex flex-1 flex-col gap-2'>
                      <label>Staff settings (optional)</label>
                      <div className='flex flex-row gap-2'>
                        <Toggle
                          name='isLeader'
                          label='Leader'
                          validateOnChange
                        />
                        <label>Leader</label>
                      </div>
                      <div className='flex flex-row gap-2'>
                        <Toggle
                          name='inOrientation'
                          label='In orientation'
                          validateOnChange
                        />
                        <label>In orientation</label>
                      </div>
                      <div className='flex flex-row gap-2'>
                        <Toggle
                          name='canTakeCall'
                          label='Can take call'
                          validateOnChange
                        />
                        <label>Can take call</label>
                      </div>
                      <p
                        className='min-h-4 text-xs text-cherry-600'
                        role={
                          (touched.isLeader ||
                            touched.inOrientation ||
                            touched.canTakeCall) &&
                          errors.isLeader
                            ? 'alert'
                            : undefined
                        }
                        aria-live='polite'
                      >
                        {(touched.isLeader ||
                          touched.inOrientation ||
                          touched.canTakeCall) &&
                        typeof errors.isLeader === 'string'
                          ? errors.isLeader
                          : ' '}
                      </p>
                    </div>
                  </div>
                  <div className='flex flex-col gap-2'>
                    <label>Working days</label>
                    <div
                      className={`flex flex-row gap-2 ${values.role === Role.PRN ? 'staff-departments-disabled' : ''}`}
                      role='group'
                      aria-label='Working days'
                      aria-disabled={values.role === Role.PRN}
                    >
                      {Array.from({ length: 7 }, (_, index) => {
                        const value = index + 1;
                        const subtitle =
                          value === 3
                            ? 'Part time'
                            : value === 4
                              ? 'Full time'
                              : undefined;
                        return (
                          <button
                            key={value}
                            type='button'
                            aria-pressed={values.workingDays === value}
                            aria-label={`${value} days${subtitle ? `, ${subtitle}` : ''}`}
                            disabled={values.role === Role.PRN}
                            className={`flex h-15 w-15 cursor-pointer flex-col justify-center gap-1 rounded-2xl border border-grey-200 font-sans font-semibold hover:border-mint-600 hover:bg-mint-50 sm:h-20 sm:w-20 ${values.workingDays === value ? 'border-2 border-mint-600 bg-mint-100 text-mint-600' : ''} disabled:cursor-not-allowed disabled:opacity-50`}
                            onClick={() => {
                              void setFieldValue('workingDays', value, true);
                              void setFieldTouched(
                                'preferredWorkingDays',
                                true,
                                false,
                              );
                            }}
                          >
                            {value}
                            {subtitle && (
                              <span className='text-xs font-normal'>
                                {subtitle}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <p
                      className='min-h-4 text-xs text-cherry-600'
                      role={touched.workingDays && errors.workingDays ? 'alert' : undefined}
                      aria-live='polite'
                    >
                      {touched.workingDays &&
                      typeof errors.workingDays === 'string'
                        ? errors.workingDays
                        : ' '}
                    </p>
                  </div>
                  <div className='flex flex-col gap-2'>
                    <label>Preferred working days (optional)</label>
                    <div
                      className={`flex flex-row gap-2 ${values.role === Role.PRN ? 'staff-departments-disabled' : ''}`}
                    >
                      {values.preferredWorkingDays.map((day, index) => (
                        <DayControl
                          key={days[index]}
                          index={index}
                          name={days[index]}
                          value={day}
                          fieldName='preferredWorkingDays'
                          validateOnChange
                          disabled={values.role === Role.PRN}
                        />
                      ))}
                    </div>
                    <p
                      className='min-h-4 text-xs text-cherry-600'
                      role={touched.preferredWorkingDays && errors.preferredWorkingDays ? 'alert' : undefined}
                      aria-live='polite'
                    >
                      {values.role !== Role.PRN &&
                      typeof errors.preferredWorkingDays === 'string'
                        ? errors.preferredWorkingDays
                        : ' '}
                    </p>
                  </div>
                  <IpcField staffNames={staffNames} />
                  {typeof status === 'string' && (
                    <p role='alert'>Unable to save staff: {status}</p>
                  )}
                  <div className='flex flex-row justify-end'>
                    <Button
                      type='submit'
                      disabled={isSubmitting || isValidating || !isValid}
                    >
                      Save
                    </Button>
                  </div>
                </div>
              </Form>
            )}
          </Formik>
        )}
      </PageContent>
      <Dialog
        open={showDelModal}
        title={staff ? `Delete ${staff.firstName} ${staff.lastName}?` : ''}
        onCancel={() => setShowDelModal(false)}
        onConfirm={handleDelete}
        confirmLabel='Delete staff'
        confirmVariant='danger'
      >
        <div className='flex flex-col gap-3'>
          <p>{`This removes ${staff?.firstName} from the staff list and from future schedules. Their ${staff?.ipcIds.length ?? 0} interpersonal conflicts will be cleared too. Existing schedules in History stay as they are.`}</p>
          <p className='font-semibold'>This can't be undone.</p>
          {deleteError && (
            <p role='alert'>Unable to delete staff: {deleteError}</p>
          )}
        </div>
      </Dialog>
    </>
  );
};

export default StaffForm;
