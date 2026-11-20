import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {ConfigProvider} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {createRoot} from 'react-dom/client';
import {BrowserRouter} from 'react-router';
import App from './App';

// AntD 默认 token，不建第二套主题（架构 §13.5 反面约束）
const queryClient = new QueryClient({
  defaultOptions: {queries: {retry: 1, refetchOnWindowFocus: false}},
});

createRoot(document.getElementById('root')!).render(
  <ConfigProvider locale={zhCN}>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </ConfigProvider>,
);
