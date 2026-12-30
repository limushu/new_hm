import { createRoot } from 'react-dom/client';
import ThemeProvider from '../../components/ThemeProvider';
import '../../styles.css';
import '../../themes.css';
import '../../components/workspace.css';
import '../../components/buttons.css';
import RemoteAccess from './RemoteAccess';

// No local workspace, native host initialization or sign-in in the browser.
const root = createRoot(document.getElementById('root')!);
if (window.self !== window.top || !window.isSecureContext)
  root.render(<p>请在独立的 HTTPS 页面打开远程工作区。</p>);
else
  root.render(
    <ThemeProvider>
      <RemoteAccess standalone role="phone" cases={[]} visible dismiss={() => {}} />
    </ThemeProvider>,
  );
