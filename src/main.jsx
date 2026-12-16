import './index.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import MapWindow from './MapWindow.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { I18nProvider } from './i18n';
import { applyColorTheme, readColorTheme } from './theme';
import { plugins } from './plugins';

applyColorTheme(readColorTheme());

const isLinux = /Linux/i.test(`${navigator.platform} ${navigator.userAgent}`);
document.documentElement.classList.toggle('platform-linux', isLinux);

const searchParams = new window.URLSearchParams(window.location.search);
const isMapWindow = searchParams.get('map') === '1';
const pluginWindowId = searchParams.get('pluginWindow');
const pluginWindow = plugins.find(
  (plugin) => plugin.id === pluginWindowId && plugin.window?.component,
);
const PluginWindowComponent = pluginWindow?.window?.component;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <I18nProvider>
      <ErrorBoundary>
        {isMapWindow ? <MapWindow /> : PluginWindowComponent ? <PluginWindowComponent /> : <App />}
      </ErrorBoundary>
    </I18nProvider>
  </React.StrictMode>,
);
