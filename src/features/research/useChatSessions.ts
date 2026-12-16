import { useEffect, useState } from 'react';
import { modelHistory, type SessionSummary } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

export function useChatSessions() {
  const [rows, setRows] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let revision = 0;
    async function refresh() {
      const check = ++revision;
      try {
        const values = await modelHistory.list();
        if (check === revision) {
          setRows([...values].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)));
          setError('');
        }
      } catch (e) {
        if (check === revision) setError(errorMessage(e));
      } finally {
        if (check === revision) setLoading(false);
      }
    }
    void refresh();
    window.addEventListener('anjian:chat-history-changed', refresh);
    return () => {
      revision++;
      window.removeEventListener('anjian:chat-history-changed', refresh);
    };
  }, []);
  return { rows, loading, error };
}
