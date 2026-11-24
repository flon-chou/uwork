/// <reference types="vite/client" />

// 入口：ThemeProvider（ConfigProvider theme+cssVar + antd App）单源承载主题与反馈上下文；
// 静态 message/Modal.confirm/notification 全站禁用（console-ui.md §10）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {createRoot} from 'react-dom/client';
import {BrowserRouter} from 'react-router';
import App from './App';
import './styles/global.css';
import ThemeProvider from './theme/ThemeProvider';

const queryClient = new QueryClient({
  defaultOptions: {queries: {retry: 1, refetchOnWindowFocus: false}},
});

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <ThemeProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ThemeProvider>
  </QueryClientProvider>,
);
