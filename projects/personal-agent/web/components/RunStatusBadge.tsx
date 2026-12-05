import { Badge } from '@jasonkeung/design-system/badge';
import { isActive, type Run, type RunStatus } from '../../shared/domain.js';

const variants = {
  queued: 'info',
  dispatching: 'info',
  running: 'accent',
  completed: 'accent',
  failed: 'danger',
  cancelled: 'default',
  indeterminate: 'warning',
} as const satisfies Record<RunStatus, string>;

export function RunStatusBadge({ run }: { run: Run }) {
  return (
    <Badge variant={variants[run.status]} className="capitalize">
      {isActive(run) && <span className="run-dot" aria-hidden="true" />}
      {run.status}
    </Badge>
  );
}
