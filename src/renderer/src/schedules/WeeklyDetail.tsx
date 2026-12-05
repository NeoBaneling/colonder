import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import {
  Dept,
  Role,
  sortStaffByDepartment,
  type ScheduleSegment,
  type WeeklyAssignment,
  type WeeklySchedule,
} from '@app/types';
import { Button } from '../inputs/Button';
import { TimePicker } from '../inputs/TimePicker';
import { formatTime } from '../inputs/time';
import { Dialog } from '../layout/Dialog';
import { PageContent } from '../layout/PageContent';
import { useToast } from '../layout/Toast';
import { getSegmentWeeks } from '../../../weekly';
import { PrintFooter } from './PrintFooter';
import { fmtDept } from '../util';

type SelectedAssignment = {
  key: string;
  left: number;
  name: string;
  time: string;
};

const dateLabel = (date: string) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00.000Z`));

const weekdayLabel = (date: string) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00.000Z`));

const assignmentKey = (assignment: WeeklyAssignment) =>
  `${assignment.date}:${assignment.staffId}`;

const assignmentsEqual = (
  left: WeeklyAssignment[],
  right: WeeklyAssignment[],
) => {
  if (left.length !== right.length) return false;
  const sortByKey = (a: WeeklyAssignment, b: WeeklyAssignment) =>
    assignmentKey(a).localeCompare(assignmentKey(b));
  const sortedLeft = [...left].sort(sortByKey);
  const sortedRight = [...right].sort(sortByKey);
  return sortedLeft.every((assignment, index) => {
    const saved = sortedRight[index];
    return (
      assignmentKey(assignment) === assignmentKey(saved) &&
      assignment.department === saved.department &&
      assignment.room === saved.room &&
      assignment.startTime === saved.startTime
    );
  });
};

const departmentRows = (segment: ScheduleSegment) => [
  { key: `dept-${Dept.PRE}`, label: 'PREOP', department: Dept.PRE, room: null, sectionEnd: true },
  { key: `dept-${Dept.PACU}`, label: 'PACU', department: Dept.PACU, room: null, sectionEnd: true },
  ...Array.from(
    { length: segment.state.settingsSnapshot.procRooms },
    (_, index) => ({
      key: `dept-${Dept.PROC}-${index + 1}`,
      label: `PR ${index + 1}`,
      department: Dept.PROC,
      room: index + 1,
      sectionEnd: false,
    }),
  ),
  {
    key: 'charge',
    label: 'CHARGE',
    department: 'CHARGE' as const,
    room: null,
    sectionEnd: true,
    sectionStart: true,
  },
];

type DepartmentRow = ReturnType<typeof departmentRows>[number];

type PendingUntrainedMove = {
  key: string;
  date: string;
  department: DepartmentRow;
  staffName: string;
};

export const WeeklyDetailPage = () => {
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const { scheduleId, weekStart } = useParams();
  const [segment, setSegment] = useState<ScheduleSegment | null>(null);
  const [schedule, setSchedule] = useState<WeeklySchedule | null>(null);
  const [assignments, setAssignments] = useState<WeeklyAssignment[]>([]);
  const [draggedAssignmentKey, setDraggedAssignmentKey] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [warningDropTargetKey, setWarningDropTargetKey] = useState<string | null>(
    null,
  );
  const [pendingUntrainedMove, setPendingUntrainedMove] =
    useState<PendingUntrainedMove | null>(null);
  const [selected, setSelected] = useState<SelectedAssignment | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dashboardActionHandled = useRef(false);
  const navigationState =
    typeof location.state === 'object' && location.state !== null
      ? location.state
      : null;
  const dashboardAction =
    navigationState && 'dashboardAction' in navigationState
      ? navigationState.dashboardAction
      : null;
  const dashboardFilename =
    navigationState && 'filename' in navigationState
      ? navigationState.filename
      : null;

  useEffect(() => {
    let active = true;
    const loadWeeklySchedule = async () => {
      if (!scheduleId || !weekStart) {
        setError('A schedule and week are required.');
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      setError(null);
      setSelected(null);
      try {
        const savedSegments = await window.segments.list();
        const match = savedSegments.find((item) => item.id === Number(scheduleId));
        if (!match) throw new Error('This schedule could not be found.');
        const week = getSegmentWeeks(match).find(
          (item) => item.start === weekStart,
        );
        if (!week) {
          throw new Error('This week does not belong to the selected schedule.');
        }

        const weeklySchedule = await window.weeklySchedules.getOrCreate(
          match.id,
          weekStart,
        );
        if (!active) return;
        setSegment(match);
        setSchedule(weeklySchedule);
        setAssignments(weeklySchedule.assignments);
      } catch (loadError: unknown) {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : 'Unable to load the weekly schedule.',
          );
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };

    void loadWeeklySchedule();
    return () => {
      active = false;
    };
  }, [scheduleId, weekStart]);

  const weeks = useMemo(
    () => (segment ? getSegmentWeeks(segment) : []),
    [segment],
  );
  const currentWeek = weeks.find((week) => week.start === weekStart) ?? null;
  const hasChanges = schedule !== null && !assignmentsEqual(
    assignments,
    schedule.assignments,
  );
  const departments = useMemo(
    () => (segment ? departmentRows(segment) : []),
    [segment],
  );
  const staffById = useMemo(
    () =>
      new Map(
        sortStaffByDepartment(segment?.state.staffSnapshot ?? []).map((person) => [
          person.id,
          person,
        ]),
      ),
    [segment],
  );
  const onCallDepartmentFor = (staffId: number, date: string) => {
    const key = `${staffId}:${date}`;
    const department = segment?.state.onCallDepartments?.[key];
    if (department === Dept.PACU || department === Dept.PROC) return department;
    return staffById.get(staffId)?.departments.includes(Dept.PACU)
      ? Dept.PACU
      : Dept.PROC;
  };
  const draggedAssignment = assignments.find(
    (assignment) => assignmentKey(assignment) === draggedAssignmentKey,
  );
  const draggedPerson = draggedAssignment
    ? staffById.get(draggedAssignment.staffId)
    : undefined;
  const groupedAssignments = useMemo(() => {
    const groups = new Map<string, WeeklyAssignment[]>();
    for (const department of departments) {
      for (const date of currentWeek?.dates ?? []) {
        groups.set(`${department.key}:${date}`, []);
      }
    }
    for (const assignment of assignments) {
      const department = departments.find(
        (candidate) =>
          candidate.department === assignment.department &&
          candidate.room === assignment.room,
      );
      if (!department) continue;
      groups.get(`${department.key}:${assignment.date}`)?.push(assignment);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => {
        const personA = staffById.get(a.staffId);
        const personB = staffById.get(b.staffId);
        return (
          (personA?.firstName ?? '').localeCompare(personB?.firstName ?? '') ||
          (personA?.lastName ?? '').localeCompare(personB?.lastName ?? '') ||
          a.staffId - b.staffId
        );
      });
    }
    return groups;
  }, [assignments, currentWeek, departments, staffById]);
  const appGroupedAssignments = useMemo(
    () =>
      new Map(
        [...groupedAssignments].map(([key, group]) => [
          key,
          [...group].sort((a, b) => {
            const personA = staffById.get(a.staffId);
            const personB = staffById.get(b.staffId);
            return (
              a.startTime.localeCompare(b.startTime) ||
              (personA?.firstName ?? '').localeCompare(
                personB?.firstName ?? '',
              ) ||
              (personA?.lastName ?? '').localeCompare(
                personB?.lastName ?? '',
              ) ||
              a.staffId - b.staffId
            );
          }),
        ]),
      ),
    [groupedAssignments, staffById],
  );

  const openEditor = (
    event: MouseEvent<HTMLButtonElement>,
    assignment: WeeklyAssignment,
  ) => {
    const person = staffById.get(assignment.staffId);
    if (!person) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    setSelected({
      key: assignmentKey(assignment),
      left: bounds.left,
      name: `${person.firstName} ${person.lastName}`,
      time: assignment.startTime,
    });
  };

  const closeEditor = () => setSelected(null);

  const updateStartTime = (startTime: string) => {
    if (!selected) return;
    setAssignments((current) =>
      current.map((assignment) =>
        assignmentKey(assignment) === selected.key
          ? { ...assignment, startTime }
          : assignment,
      ),
    );
    setSelected(null);
  };

  const canDropAssignment = (
    draggedKey: string | null,
    date: string,
  ) => {
    if (!draggedKey) return false;
    const assignment = assignments.find(
      (candidate) => assignmentKey(candidate) === draggedKey,
    );
    const person = assignment && staffById.get(assignment.staffId);
    return Boolean(assignment && person && assignment.date === date);
  };

  const isUntrainedDrop = (
    draggedKey: string | null,
    date: string,
    department: Dept | 'CHARGE',
  ) => {
    if (!draggedKey) return false;
    const assignment = assignments.find(
      (candidate) => assignmentKey(candidate) === draggedKey,
    );
    const person = assignment && staffById.get(assignment.staffId);
    return Boolean(
      assignment &&
        person &&
        assignment.date === date &&
        assignment.department !== department &&
        (department === 'CHARGE'
          ? person.role !== Role.ChargeNurse
          : !person.departments.includes(department)),
    );
  };

  const moveAssignment = (
    key: string,
    date: string,
    department: DepartmentRow,
  ) => {
    setAssignments((current) =>
      current.map((assignment) =>
        assignmentKey(assignment) === key
          ? {
              ...assignment,
              date,
              department: department.department,
              room: department.room,
            }
          : assignment,
      ),
    );
  };

  const handleAssignmentDrop = (
    event: DragEvent<HTMLTableCellElement>,
    date: string,
    department: DepartmentRow,
  ) => {
    event.preventDefault();
    const key = event.dataTransfer.getData('text/plain') || draggedAssignmentKey;
    if (!canDropAssignment(key, date) || !key) {
      setDraggedAssignmentKey(null);
      setDropTargetKey(null);
      setWarningDropTargetKey(null);
      return;
    }

    const assignment = assignments.find(
      (candidate) => assignmentKey(candidate) === key,
    );
    const person = assignment && staffById.get(assignment.staffId);
    const isMoving = Boolean(
      assignment &&
        (assignment.department !== department.department ||
          assignment.room !== department.room),
    );
    if (
      isMoving &&
      person &&
      isUntrainedDrop(key, date, department.department)
    ) {
      setPendingUntrainedMove({
        key,
        date,
        department,
        staffName: `${person.firstName} ${person.lastName}`,
      });
    } else {
      moveAssignment(key, date, department);
    }
    setDraggedAssignmentKey(null);
    setDropTargetKey(null);
    setWarningDropTargetKey(null);
  };

  const confirmUntrainedMove = () => {
    if (!pendingUntrainedMove) return;
    moveAssignment(
      pendingUntrainedMove.key,
      pendingUntrainedMove.date,
      pendingUntrainedMove.department,
    );
    setPendingUntrainedMove(null);
  };

  const confirmSchedule = async () => {
    if (!schedule) return;
    setIsSaving(true);
    setError(null);
    try {
      const saved = await window.weeklySchedules.save(
        schedule.id,
        assignments,
        true,
      );
      setSchedule(saved);
      setAssignments(saved.assignments);
      toast.success(
        'Weekly schedule confirmed',
        'Your weekly schedule is up to date.',
      );
    } catch (saveError: unknown) {
      const message =
        saveError instanceof Error
          ? saveError.message
          : 'Unable to save the weekly schedule.';
      setError(message);
      toast.failure("Couldn't confirm weekly schedule", message);
    } finally {
      setIsSaving(false);
    }
  };

  const downloadSchedule = async (filename?: string) => {
    if (!currentWeek) return;
    setError(null);
    try {
      await window.schedules.downloadPdf(
        filename ?? `Weekly schedule ${currentWeek.start} - ${currentWeek.end}.pdf`,
      );
    } catch (downloadError: unknown) {
      setError(
        downloadError instanceof Error
          ? downloadError.message
          : 'Unable to download the weekly schedule.',
      );
    }
  };

  useEffect(() => {
    if (isLoading || !segment || !currentWeek || dashboardActionHandled.current) {
      return;
    }
    if (dashboardAction !== 'print' && dashboardAction !== 'download') return;
    dashboardActionHandled.current = true;
    if (dashboardAction === 'print') {
      window.print();
    } else {
      void downloadSchedule(
        typeof dashboardFilename === 'string' ? dashboardFilename : undefined,
      );
    }
  }, [currentWeek, dashboardAction, dashboardFilename, isLoading, segment]);

  const renderAssignment = (
    assignment: WeeklyAssignment,
    interactive: boolean,
  ) => {
    const person = staffById.get(assignment.staffId);
    if (!person) return null;
    const key = assignmentKey(assignment);
    const isOnCall = segment?.state.onCall.includes(
      `${assignment.staffId}:${assignment.date}`,
    );
    const onCallDepartment = isOnCall
      ? onCallDepartmentFor(assignment.staffId, assignment.date)
      : undefined;
    const onCallClass =
      onCallDepartment === Dept.PACU
        ? ' weekly-assignment-oncall-pacu'
        : onCallDepartment === Dept.PROC
          ? ' weekly-assignment-oncall-proc'
          : '';
    const personLabel = (
      <span className="weekly-assignment-person">
        <span>
          {person.firstName} {person.lastName.slice(0, 1)}.
        </span>
        {onCallDepartment !== undefined && (
          <>
            <span
              className={`weekly-marker weekly-marker-oncall weekly-marker-oncall-${onCallDepartment === Dept.PACU ? 'pacu' : 'proc'}`}
              aria-label="On call"
              title="On call"
            >
              OC
            </span>
            <span className="weekly-assignment-oncall-print">on call</span>
          </>
        )}
        {person.isLeader && (
          <span
            role="img"
            className="weekly-marker weekly-marker-leader"
            aria-label="Leader"
            title="Leader"
          />
        )}
        {person.inOrientation && (
          <span
            role="img"
            className="weekly-marker weekly-marker-orientation"
            aria-label="In orientation"
            title="In orientation"
          />
        )}
      </span>
    );

    if (!interactive) {
      return (
        <div key={key} className={`weekly-assignment${onCallClass}`}>
          {personLabel}
          <span className="weekly-assignment-time">
            {formatTime(assignment.startTime)}
          </span>
        </div>
      );
    }

    if (selected?.key === key) {
      return (
        <div
          key={key}
          className="weekly-assignment weekly-assignment-editing"
        >
          {personLabel}
          <TimePicker
            name="weekly-start-time"
            label={`Start time · ${selected.name}`}
            value={selected.time}
            inline
            openOnMount
            popoverAnchorLeft={selected.left}
            className="weekly-assignment-time time-picker-inline"
            onChange={updateStartTime}
            onCancel={closeEditor}
          />
        </div>
      );
    }

    return (
      <button
        key={key}
        type="button"
        draggable
        className={`weekly-assignment${onCallClass}${draggedAssignmentKey === key ? ' weekly-assignment-dragging' : ''}`}
        onDragStart={(event) => {
          event.dataTransfer.setData('text/plain', key);
          event.dataTransfer.effectAllowed = 'move';
          setDraggedAssignmentKey(key);
          setSelected(null);
        }}
        onDragEnd={() => {
          setDraggedAssignmentKey(null);
          setDropTargetKey(null);
          setWarningDropTargetKey(null);
        }}
        onClick={(event) => openEditor(event, assignment)}
        aria-label={`Edit ${person.firstName} ${person.lastName} start time for ${weekdayLabel(assignment.date)}, ${dateLabel(assignment.date)}`}
      >
        {personLabel}
        <span className="weekly-assignment-time">
          {formatTime(assignment.startTime)}
        </span>
      </button>
    );
  };

  const renderAssignmentList = (
    list: WeeklyAssignment[],
    className: string,
    interactive: boolean,
    warningLabel?: string,
  ) => (
    <div className={`weekly-assignment-list ${className}`}>
      {warningLabel && (
        <span
          role="img"
          className="weekly-drop-warning bi bi-exclamation-triangle-fill"
          aria-label={warningLabel}
          title={warningLabel}
        />
      )}
      {list.map((assignment) => renderAssignment(assignment, interactive))}
    </div>
  );

  return (
    <PageContent
      title="Weekly schedule"
      canReturn
      actions={[
        {
          ariaLabel: 'Print weekly schedule',
          icon: 'bi-printer',
          variant: 'outlined',
          onClick: () => window.print(),
        },
        {
          ariaLabel: 'Download weekly schedule',
          icon: 'bi-download',
          variant: 'outlined',
          onClick: () => void downloadSchedule(),
        },
      ]}
    >
      {isLoading ? (
        <p role="status">Loading weekly schedule…</p>
      ) : error && !segment ? (
        <p role="alert">{error}</p>
      ) : segment && currentWeek ? (
        <div className="weekly-print-page flex min-w-0 flex-col gap-4">
          <h2 className="weekly-pdf-heading">
            Week of {dateLabel(currentWeek.start)} – {dateLabel(currentWeek.end)},{' '}
            {currentWeek.end.slice(0, 4)}
          </h2>
          <label className="flex items-center gap-2 text-sm font-semibold text-grey-900">
            Week of
            <select
              aria-label="Week of"
              value={weekStart}
              onChange={(event) =>
                navigate(`/schedules/${segment.id}/weekly/${event.target.value}`)
              }
              className="min-w-40 rounded-lg border border-grey-200 bg-white px-3 py-2 text-sm"
            >
              {weeks.map((week) => (
                <option key={week.start} value={week.start}>
                  {dateLabel(week.start)} - {dateLabel(week.end)}
                </option>
              ))}
            </select>
          </label>

          <div className="weekly-schedule-scroll">
            <table className="weekly-schedule-grid">
              <thead>
                <tr>
                  <th aria-hidden="true" />
                  {currentWeek.dates.map((date, index) => (
                    <th
                      key={date}
                      scope="col"
                      className={index % 2 === 1 ? 'weekly-day-shaded' : ''}
                    >
                      <span>{weekdayLabel(date)}</span>
                      <span className="weekly-date-label">{dateLabel(date)}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {departments.map((department) => (
                  <tr
                    key={department.key}
                    className={[
                      department.sectionEnd ? 'weekly-section-divider' : '',
                      'sectionStart' in department && department.sectionStart
                        ? 'weekly-section-start'
                        : '',
                    ].filter(Boolean).join(' ')}
                  >
                    <th scope="row">{department.label}</th>
                    {currentWeek.dates.map((date, index) => {
                      const dayAssignments =
                        appGroupedAssignments.get(`${department.key}:${date}`) ?? [];
                      const targetKey = `${department.key}:${date}`;
                      const isUntrainedTarget =
                        canDropAssignment(
                          draggedAssignmentKey,
                          date,
                        ) &&
                        isUntrainedDrop(
                          draggedAssignmentKey,
                          date,
                          department.department,
                        );
                      const warningLabel =
                        isUntrainedTarget && draggedPerson
                          ? `Warning: ${draggedPerson.firstName} ${draggedPerson.lastName} is not trained in ${
                              department.department === 'CHARGE'
                                ? 'CHARGE'
                                : fmtDept(department.department)
                            }`
                          : undefined;
                      return (
                        <td
                          key={date}
                          className={[
                            index % 2 === 1 ? 'weekly-day-shaded' : '',
                            dropTargetKey === targetKey ? 'weekly-drop-target' : '',
                          ].filter(Boolean).join(' ')}
                          onDragOver={(event) => {
                            if (
                              canDropAssignment(
                                draggedAssignmentKey,
                                date,
                              )
                            ) {
                              event.preventDefault();
                              event.dataTransfer.dropEffect = 'move';
                              setDropTargetKey(targetKey);
                              setWarningDropTargetKey(
                                isUntrainedTarget ? targetKey : null,
                              );
                            } else {
                              setDropTargetKey(null);
                              setWarningDropTargetKey(null);
                            }
                          }}
                          onDragLeave={(event) => {
                            const relatedTarget = event.relatedTarget;
                            if (
                              !(relatedTarget instanceof Node) ||
                              !event.currentTarget.contains(relatedTarget)
                            ) {
                              setDropTargetKey(null);
                              setWarningDropTargetKey(null);
                            }
                          }}
                          onDrop={(event) =>
                            handleAssignmentDrop(event, date, department)
                          }
                        >
                          {renderAssignmentList(
                            dayAssignments,
                            'weekly-assignment-list-screen',
                            true,
                            warningDropTargetKey === targetKey
                              ? warningLabel
                              : undefined,
                          )}
                          {renderAssignmentList(
                            groupedAssignments.get(targetKey) ?? [],
                            'weekly-assignment-list-print',
                            false,
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="weekly-print-actions flex justify-end">
            <Button
              onClick={() => void confirmSchedule()}
              disabled={isSaving || !hasChanges}
            >
              {isSaving ? 'Saving…' : 'Confirm'}
            </Button>
          </div>
          <PrintFooter pageNumber={1} totalPages={1} />
        </div>
      ) : (
        <p role="alert">{error ?? 'This weekly schedule could not be found.'}</p>
      )}
      <Dialog
        open={pendingUntrainedMove !== null}
        onCancel={() => setPendingUntrainedMove(null)}
        onConfirm={confirmUntrainedMove}
        title="Confirm untrained assignment"
      >
        {pendingUntrainedMove && (
          <p>
            {pendingUntrainedMove.staffName} is not trained in{' '}
            {pendingUntrainedMove.department.department === 'CHARGE'
              ? 'CHARGE'
              : fmtDept(pendingUntrainedMove.department.department)}.
            {' '}Are you sure you want to move them here?
          </p>
        )}
      </Dialog>
    </PageContent>
  );
};

export default WeeklyDetailPage;
