import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { AuthProvider, RouteProvider, ThemeProvider, ToastProvider } from './lib/store';

const el = document.getElementById('root')!;
createRoot(el).render(
  <ThemeProvider>
    <ToastProvider>
      <RouteProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </RouteProvider>
    </ToastProvider>
  </ThemeProvider>,
);
