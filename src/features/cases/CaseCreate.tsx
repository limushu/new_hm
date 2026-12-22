import PageCreate from '../../components/PageCreate';
import type { CaseStatus } from '../../domain/types';

export default function CaseCreate({
  statuses,
  selected,
  onCreate,
  disabled,
}: {
  statuses: CaseStatus[];
  selected?: string | null;
  onCreate: (statusId: string) => void;
  disabled?: boolean;
}) {
  return (
    <PageCreate
      label="新建案件"
      disabled={disabled || !statuses.length}
      onCreate={() => onCreate(selected ?? statuses[0].id)}
      optionsLabel="按状态新建案件"
      options={statuses.map((status) => ({
        id: status.id,
        label: '在「' + status.name + '」中新建',
        onSelect: () => onCreate(status.id),
      }))}
    />
  );
}
