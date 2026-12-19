import { lazy, Suspense, useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import Button from '../../components/Button';
import type { Material } from '../../domain/types';

const PrintDialog = lazy(() => import('./PrintDialog'));

export default function PrintMaterials({ caseId, files }: { caseId: string; files: Material[] }) {
  const [selection, select] = useState<Material[]>();
  const stale =
    selection &&
    (selection.length !== files.length ||
      selection.some(
        (f, i) =>
          f.id !== files[i].id ||
          f.name !== files[i].name ||
          f.caseId !== caseId ||
          f.size !== files[i].size ||
          !!files[i].deletedAt,
      ));
  useEffect(() => {
    if (stale) select(undefined);
  }, [stale]);
  return (
    <>
      <Button icon={Printer} disabled={!files.length} onClick={() => select(files)}>
        打印
      </Button>
      {selection && !stale && (
        <Suspense fallback={<span role="status">正在准备打印…</span>}>
          <PrintDialog caseId={caseId} files={selection} onClose={() => select(undefined)} />
        </Suspense>
      )}
    </>
  );
}
