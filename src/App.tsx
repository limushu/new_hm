import { assistantArchived } from './platform/syncActivity';
import CaseResearch from './features/research/CaseResearch';
import { RobotSession } from './features/research/dsh/Robot';
import { useAssistantStandby } from './features/research/assistantStartup';
import AssistantMark from './components/AssistantMark';
import PaneResize from './components/PaneResize';
import {
  generalChatId,
  type CaseChatEntry,
  type ComposerDraft,
} from './features/research/caseAssistant';
import { observeViewport } from './platform/viewport';
import { compactViewport } from './platform/layout';
import BrandMark from './components/BrandMark';
import RetainedView from './components/RetainedView';
import Welcome from './components/Welcome';
import { WELCOME_EDITION } from './domain/welcome';
import UpdateNotice from './components/UpdateNotice';
import Contacts, { ContactDetail } from './features/contacts/Contacts';
import { lazy as lazyView, Suspense as PendingView } from 'react';
import SettingsPage from './features/settings/Settings';
import GlobalSearch from './components/GlobalSearch';
import Notifications from './components/Notifications';
import ScheduledTasksPage from './features/automations/ScheduledTasksPage';
import { useSubsystems } from './platform/SubsystemProvider';
import { supports } from './platform/subsystems';
import Trash from './components/Trash';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCloudSync } from './platform/SyncProvider';
import { useDeviceAgendaActions } from './platform/DeviceAgendaProvider';
import {
  CalendarDays,
  CalendarClock,
  Folder,
  Settings,
  Trash2,
  Users,
  Search,
  Bell,
  PanelLeftClose,
  Smartphone,
  PanelLeftOpen,
} from 'lucide-react';
import { command, nativeRuntime, previewMode } from './services/repository';
import { emptyWorkspace } from './domain/types';
import type {
  CaseFile,
  CaseHeader,
  CaseStatus,
  Commands,
  Contact,
  SaveAction,
  Workspace,
} from './domain/types';
import { mergeCaseHeader } from './domain/caseHeader';
import CasePage, { type CaseNavigation } from './features/cases/CasePage';
import Calendar from './features/calendar/Calendar';
import CaseBoard from './features/cases/CaseBoard';
import MiniCalendar from './features/calendar/MiniCalendar';
import { dateKey } from './domain/calendar';
import { useSystemBack } from './platform/useSystemBack';
import { useBackNavigation } from './components/useBackNavigation';

export default function App() {
  useSystemBack();
  const { manifest } = useSubsystems();
  const remoteRole =
    nativeRuntime && supports(manifest, 'remote-host')
      ? 'desktop'
      : nativeRuntime && supports(manifest, 'remote-client')
        ? 'phone'
        : undefined;
  const [showRemote, setShowRemote] = useState(false);
  const phoneAssistant = remoteRole === 'phone';
  const hasSchedules = nativeRuntime && supports(manifest, 'agent-task-scheduling');
  const hasPlugins = nativeRuntime && supports(manifest, 'assistant-plugins');
  useEffect(() => observeViewport(window, document.documentElement), []);
  const [data, setData] = useState<Workspace>(emptyWorkspace);
  const [page, setPage] = useState('today');
  const [navCollapsed, setNavCollapsed] = useState(
    () => localStorage.getItem('anjian:sidebar-collapsed') === '1',
  );
  const toggleNav = useCallback(
    () =>
      setNavCollapsed((previous) => {
        localStorage.setItem('anjian:sidebar-collapsed', previous ? '0' : '1');
        return !previous;
      }),
    [],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '\\' && !document.querySelector('dialog:modal')) {
        e.preventDefault();
        toggleNav();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [toggleNav]);
  const [compact, setCompact] = useState(() => matchMedia(compactViewport).matches);
  useEffect(() => {
    const query = matchMedia(compactViewport);
    const update = () => setCompact(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);
  const [calendarDate, setCalendarDate] = useState(() => dateKey(new Date()));
  const [todayRequest, setTodayRequest] = useState(0);
  const [calendarView, setCalendarView] = useState<'week' | 'day' | 'month' | 'agenda'>(() =>
    matchMedia(compactViewport).matches ? 'agenda' : 'week',
  );
  const [query, setQuery] = useState('');
  const [opened, setOpened] = useState<string | null>(null);
  const caseNavigation = useRef<CaseNavigation>(null);
  const [draft, setDraft] = useState<CaseFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [assistant, setAssistant] = useState(false);
  const [generalEntry, setGeneralEntry] = useState<CaseChatEntry>();
  const [caseTab, setCaseTab] = useState('overview');
  const [chatEntry, setChatEntry] = useState<CaseChatEntry>();
  const [chatDrafts] = useState(() => new Map<string, ComposerDraft>());
  const openAssistant = useCallback(() => {
    if (!nativeRuntime) return;
    if (opened && opened !== draft?.id && caseNavigation.current)
      caseNavigation.current.openAssistant();
    else setAssistant(true);
  }, [opened, draft?.id]);
  useEffect(() => {
    const hotkey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        openAssistant();
      }
    };
    window.addEventListener('keydown', hotkey);
    window.addEventListener('anjian-open-assistant', openAssistant);
    return () => {
      window.removeEventListener('keydown', hotkey);
      window.removeEventListener('anjian-open-assistant', openAssistant);
    };
  }, [openAssistant]);
  const [welcome, setWelcome] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState<Contact | null>(null);
  const [focusMaterialId, setFocusMaterialId] = useState<string | undefined>();
  const [error, setError] = useState('');
  const [storage, setStorage] = useState<Commands['storage_info']['result'] | null>(null);
  const [syncGeneration, setSyncGeneration] = useState(0);
  useBackNavigation(() => {
    if (searchOpen) setSearchOpen(false);
    else if (notificationsOpen) setNotificationsOpen(false);
    else if (contactOpen) setContactOpen(null);
    else if (page !== 'today') setPage('today');
    else return false;
  });
  const { register: registerSync } = useCloudSync();
  const { afterSave: afterAgendaSave } = useDeviceAgendaActions();
  const syncBlocked = useRef(true);
  syncBlocked.current = loading || !!draft || welcome;
  const refresh = useCallback(async () => {
    const workspace = await command('load_workspace', {});
    setData(workspace);
    return workspace;
  }, []);
  useEffect(() => {
    // Assistant imports complete outside the regular page save callback.
    const archived = () => {
      void refresh().catch(() => setError('已收到归档回执，刷新案件材料失败。'));
    };
    window.addEventListener(assistantArchived, archived);
    return () => window.removeEventListener(assistantArchived, archived);
  }, [refresh]);
  useEffect(
    () =>
      registerSync({
        blocked: () => syncBlocked.current,
        applied: async () => {
          const workspace = await refresh();
          setOpened((id) =>
            workspace.cases.some((item) => item.id === id && !item.deletedAt) ? id : null,
          );
          setContactOpen(null);
          setSyncGeneration((value) => value + 1);
        },
      }),
    [registerSync, refresh],
  );
  useEffect(() => {
    let canceled = false;
    void command('storage_info', {})
      .then((value) => {
        if (!canceled) setStorage(value);
      })
      .catch(() => {});
    Promise.all([command('load_workspace', {}), command('get_settings', {}).catch(() => null)])
      .then(([value, settings]) => {
        if (canceled) return;
        setData(value);
        if (settings && settings.onboarding_done !== WELCOME_EDITION) {
          const previewWelcome = previewMode && new URLSearchParams(location.search).has('welcome');
          if (previewWelcome || !previewMode) setWelcome(true);
        }
      })
      .catch((e) => {
        if (!canceled) setError(String(e));
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, []);
  const save: SaveAction = useCallback(
    async <K extends keyof Commands>(name: K, args: Commands[K]['args']) => {
      const result = await command(name, args);
      await afterAgendaSave(name, args);
      if (name === 'update_case' || name === 'set_case_status') {
        setData((data) => mergeCaseHeader(data, result as CaseHeader));
      } else if (name === 'save_case_status') {
        setData((data) => ({ ...data, statuses: result as CaseStatus[] }));
      } else await refresh();
      return result;
    },
    [refresh, afterAgendaSave],
  );
  function create(statusId = 'not_started') {
    setChatEntry(undefined);
    setCaseTab('overview');
    setFocusMaterialId(undefined);
    if (draft) {
      setOpened(draft.id);
      return;
    }
    const time = new Date().toISOString();
    const item: CaseFile = {
      id: crypto.randomUUID(),
      title: '',
      caseType: 'civil',
      statusId,
      currentProceedingId: null,
      createdAt: time,
      updatedAt: time,
      deletedAt: null,
    };
    setDraft(item);
    setOpened(item.id);
  }
  const activeCases = useMemo(() => data.cases.filter((c) => !c.deletedAt), [data.cases]);
  const openItem = opened
    ? data.cases.find((c) => c.id === opened && !c.deletedAt) ||
      (draft?.id === opened ? draft : null)
    : null;
  const generalConnections = useAssistantStandby(
    loading || welcome || openItem || generalEntry || page === 'settings'
      ? undefined
      : generalChatId,
    assistant,
  );
  function closeCase() {
    setOpened(null);
    setDraft(null);
    setChatEntry(undefined);
  }
  function navigatePage(next: string) {
    const arrive = () => {
      closeCase();
      if (next === 'today') {
        setCalendarDate(dateKey(new Date()));
        setTodayRequest((value) => value + 1);
      }
      setPage(next);
    };
    if (caseNavigation.current) void caseNavigation.current.leave(arrive);
    else arrive();
  }
  function navigateCase(id: string, tab = 'overview', materialId?: string, entry?: CaseChatEntry) {
    const arrive = () => {
      if (id !== opened) closeCase();
      if (entry) setChatEntry(entry);
      setFocusMaterialId(materialId);
      setCaseTab(tab);
      setOpened(id);
    };
    if (id !== opened && caseNavigation.current) void caseNavigation.current.leave(arrive);
    else arrive();
  }
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  return (
    <div className={'app-shell' + (!compact && navCollapsed ? ' nav-collapsed' : '')}>
      {remoteRole && !loading && !welcome && (remoteRole === 'desktop' || showRemote) && (
        <PendingView fallback={null}>
          <RemoteAccess
            key={remoteRole}
            role={remoteRole}
            visible={showRemote}
            dismiss={() => setShowRemote(false)}
            cases={activeCases}
          />
        </PendingView>
      )}
      {hasPlugins && <RobotSession key={syncGeneration} cases={activeCases} />}
      {!compact && navCollapsed && (
        <button
          className="nav-restore"
          type="button"
          aria-label="展开主导航"
          title="展开主导航（Ctrl+反斜杠）"
          aria-controls="main-navigation"
          aria-expanded={false}
          onClick={toggleNav}
        >
          <PanelLeftOpen size={18} />
        </button>
      )}
      <aside className="sidebar" id="main-navigation" hidden={!compact && navCollapsed}>
        {!compact && !navCollapsed && <PaneResize pane="navigation" />}
        <div className="brand">
          <BrandMark />
          案笺
          {!compact && (
            <button
              className="nav-collapse"
              type="button"
              aria-label="收起主导航"
              title="收起主导航（Ctrl+反斜杠）"
              aria-expanded
              aria-controls="main-navigation"
              onClick={toggleNav}
            >
              <PanelLeftClose size={17} />
            </button>
          )}
        </div>
        <div className="sidebar-search-row">
          <button onClick={() => setSearchOpen(true)}>
            <Search />
            搜索<kbd>Ctrl K</kbd>
          </button>
          <button aria-label="日程提醒" title="日程提醒" onClick={() => setNotificationsOpen(true)}>
            <Bell />
          </button>
        </div>
        <nav className={phoneAssistant ? 'phone-navigation' : undefined}>
          <button
            className={page === 'today' && !openItem ? 'active' : ''}
            aria-current={page === 'today' && !openItem ? 'page' : undefined}
            onClick={() => navigatePage('today')}
          >
            <CalendarDays />
            今天
          </button>
          {hasSchedules && !compact && (
            <button
              className={page === 'automations' && !openItem ? 'active' : ''}
              aria-current={page === 'automations' && !openItem ? 'page' : undefined}
              onClick={() => navigatePage('automations')}
            >
              <CalendarClock /> 自动化任务
            </button>
          )}
          <button
            className={page === 'cases' || openItem ? 'active' : ''}
            aria-current={page === 'cases' || openItem ? 'page' : undefined}
            onClick={() => navigatePage('cases')}
          >
            <Folder />
            案件
          </button>
          {phoneAssistant && (
            <button
              type="button"
              aria-label="AI 助手"
              aria-haspopup="dialog"
              aria-expanded={showRemote}
              onClick={() => setShowRemote(true)}
            >
              <AssistantMark size={17} /> AI 助手
            </button>
          )}
          <button
            className={page === 'contacts' && !openItem ? 'active' : ''}
            aria-current={page === 'contacts' && !openItem ? 'page' : undefined}
            onClick={() => navigatePage('contacts')}
          >
            <Users />
            联系对象
          </button>
          <button
            className={page === 'trash' && !openItem ? 'active' : ''}
            aria-current={page === 'trash' && !openItem ? 'page' : undefined}
            onClick={() => navigatePage('trash')}
          >
            <Trash2 />
            回收站
          </button>
          <button
            className={page === 'settings' && !openItem ? 'active' : ''}
            aria-current={page === 'settings' && !openItem ? 'page' : undefined}
            onClick={() => navigatePage('settings')}
          >
            <Settings />
            设置
          </button>
        </nav>
        <div className="sidebar-context">
          {!compact && page === 'today' && (
            <MiniCalendar selected={calendarDate} onSelect={setCalendarDate} />
          )}
          <div className="sidebar-caption">最近案件</div>
          <div className="recent-cases">
            {activeCases.slice(0, 5).map((c) => (
              <button
                key={c.id}
                onClick={() => navigateCase(c.id)}
                title={c.title}
                aria-current={openItem?.id === c.id ? 'true' : undefined}
              >
                <Folder aria-hidden="true" />
                <span>{c.title}</span>
              </button>
            ))}
          </div>
        </div>
        <UpdateNotice floating={compact || navCollapsed} />
        <div className="sidebar-bottom">
          {nativeRuntime && (
            <button
              className="workspace-assistant-trigger"
              onClick={openAssistant}
              title={phoneAssistant ? '本机助手' : '案件助手（Ctrl+Shift+J）'}
            >
              <AssistantMark /> {phoneAssistant ? '本机助手' : '案件助手'}
            </button>
          )}

          <span className="storage-indicator">
            <i />
            {previewMode
              ? '界面预览 · 不保存'
              : nativeRuntime
                ? storage?.portable
                  ? '绿色版 · 本地保存'
                  : '本地工作空间'
                : '浏览器预览'}
          </span>
        </div>
      </aside>
      <main className="main-content">
        {previewMode && (
          <div className="preview-banner">
            界面预览 · 虚构示例 · 刷新后重置。桌面应用使用 SQLite 保存数据。
          </div>
        )}
        <div className={'mobile-utilities' + (phoneAssistant ? ' phone-utilities' : '')}>
          {hasSchedules && compact && (
            <button aria-label="自动化任务" onClick={() => navigatePage('automations')}>
              <CalendarClock />
            </button>
          )}
          {nativeRuntime && (
            <button aria-label={phoneAssistant ? '本机助手' : '案件助手'} onClick={openAssistant}>
              {phoneAssistant ? (
                <>
                  <Smartphone /> 本机助手
                </>
              ) : (
                <AssistantMark />
              )}
            </button>
          )}
          <button aria-label="搜索工作区" onClick={() => setSearchOpen(true)}>
            <Search />
          </button>
          <button aria-label="查看日程提醒" onClick={() => setNotificationsOpen(true)}>
            <Bell />
          </button>
        </div>
        {error && (
          <div className="app-error" role="alert">
            <p>{error}</p>
            <button
              onClick={() => {
                setError('');
                setLoading(true);
                void refresh()
                  .catch((e) => setError(String(e)))
                  .finally(() => setLoading(false));
              }}
            >
              重试
            </button>
          </div>
        )}
        <RetainedView key={`today-${syncGeneration}`} active={page === 'today'}>
          <Calendar
            data={data}
            openCase={navigateCase}
            newCase={() => create()}
            findCases={() => navigatePage('cases')}
            save={save}
            loading={loading}
            selected={calendarDate}
            todayRequest={todayRequest}
            onSelect={setCalendarDate}
            view={calendarView}
            onViewChange={setCalendarView}
          />
        </RetainedView>
        <RetainedView key={`cases-${syncGeneration}`} active={page === 'cases'}>
          <CaseBoard
            compact={compact}
            data={data}
            query={query}
            loading={loading}
            onQueryChange={setQuery}
            onCreate={create}
            onOpen={navigateCase}
            save={save}
            onMove={async (id, statusId) => {
              await save('set_case_status', { id, statusId });
            }}
          />
        </RetainedView>
        <RetainedView key={`contacts-${syncGeneration}`} active={page === 'contacts'}>
          <Contacts data={data} save={save} onCase={navigateCase} />
        </RetainedView>
        <RetainedView key={`trash-${syncGeneration}`} active={page === 'trash'}>
          <Trash data={data} save={save} />
        </RetainedView>
        {page === 'automations' && hasSchedules && (
          <ScheduledTasksPage
            cases={activeCases}
            openCase={navigateCase}
            openSession={(run) => {
              if (!run.session) return;
              const entry = {
                provider: run.provider,
                connection: run.connection,
                sessionId: run.session,
              };
              if (run.caseId === generalChatId) {
                setGeneralEntry(entry);
                setAssistant(true);
              } else navigateCase(run.caseId, 'conversations', undefined, entry);
            }}
          />
        )}
        <RetainedView active={page === 'settings'}>
          <SettingsPage
            save={save}
            storage={storage}
            remote={remoteRole && (() => setShowRemote(true))}
          />
        </RetainedView>
      </main>
      {welcome && <Welcome onDone={() => setWelcome(false)} />}
      {openItem && (
        <CasePage
          key={syncGeneration + openItem.id}
          navigationRef={caseNavigation}
          item={openItem}
          data={data}
          onCase={navigateCase}
          tab={caseTab}
          setTab={setCaseTab}
          chatEntry={chatEntry}
          onAgentCase={(id, entry) => navigateCase(id, 'conversations', undefined, entry)}
          onGeneralAgent={(entry) => {
            setGeneralEntry(entry);
            setAssistant(true);
          }}
          chatDrafts={chatDrafts}
          focusMaterialId={focusMaterialId}
          openMaterial={(id) => navigateCase(openItem.id, 'materials', id)}
          draft={!data.cases.some((c) => c.id === openItem.id)}
          save={save}
          close={closeCase}
          created={(id) => {
            setDraft(null);
            setOpened(id);
          }}
        />
      )}
      {searchOpen && (
        <GlobalSearch
          data={data}
          onClose={() => setSearchOpen(false)}
          onCase={navigateCase}
          onContact={setContactOpen}
        />
      )}
      {notificationsOpen && (
        <Notifications
          data={data}
          onClose={() => setNotificationsOpen(false)}
          onTasks={() => navigatePage('automations')}
          onCase={navigateCase}
        />
      )}
      {contactOpen && (
        <ContactDetail
          contact={contactOpen}
          data={data}
          save={save}
          onCase={navigateCase}
          onClose={() => setContactOpen(null)}
        />
      )}
      {assistant && (
        <CaseResearch
          connections={generalConnections}
          drafts={chatDrafts}
          entry={generalEntry}
          onOpenCase={(id, target, material) => {
            if (!activeCases.some((c) => c.id === id)) return;
            navigateCase(id, target, material);
            setGeneralEntry(undefined);
            setAssistant(false);
          }}
          onEnterCase={(id, entry) => {
            if (!activeCases.some((c) => c.id === id)) throw Error('这个案件目前不在工作区。');
            navigateCase(id, 'conversations', undefined, entry);
            setGeneralEntry(undefined);
            setAssistant(false);
          }}
          data={data}
          save={save}
          onDismiss={() => {
            setGeneralEntry(undefined);
            setAssistant(false);
          }}
        />
      )}
    </div>
  );
}

const RemoteAccess = lazyView(() => import('./features/remote/RemoteAccess'));
