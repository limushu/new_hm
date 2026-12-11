import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ThemeProvider from './components/ThemeProvider';
import SubsystemProvider from './platform/SubsystemProvider';
import SyncProvider from './platform/SyncProvider';
import DeviceAgendaProvider from './platform/DeviceAgendaProvider';
import './styles.css';
import './themes.css';
import './components/workspace.css';
import './components/buttons.css';
import './components/page-header.css';
import AssistantTestPage from './features/research/AssistantTestPage';
import './features/research/research.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {new URLSearchParams(location.search).has('zhihe-test') ? (
      <ThemeProvider>
        <AssistantTestPage />
      </ThemeProvider>
    ) : (
      <SubsystemProvider>
        <ThemeProvider>
          <DeviceAgendaProvider>
            <SyncProvider>
              <App />
            </SyncProvider>
          </DeviceAgendaProvider>
        </ThemeProvider>
      </SubsystemProvider>
    )}
  </React.StrictMode>,
);
