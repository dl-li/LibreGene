import './index.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import MapWindow from './MapWindow.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { I18nProvider } from './i18n';
import { applyColorTheme, readColorTheme } from './theme';

applyColorTheme(readColorTheme());

const isLinux = /Linux/i.test(`${navigator.platform} ${navigator.userAgent}`);
document.documentElement.classList.toggle('platform-linux', isLinux);

const isMapWindow = new window.URLSearchParams(window.location.search).get('map') === '1';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <I18nProvider>
      <ErrorBoundary>{isMapWindow ? <MapWindow /> : <App />}</ErrorBoundary>
    </I18nProvider>
  </React.StrictMode>,
);
