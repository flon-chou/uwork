// 市场 Markdown 渲染组件（2026-12-04 T1-3 自 SkillEditorPage 提取，行为不变）：
// frontmatter 经 parseFrontmatterBlocks 分离为元信息卡，正文交 react-markdown＋remark-gfm；
// 原文 HTML 按文本展示、不执行不注入（禁 rehype-raw）；链接仅放行 http(s)、站内路径与锚点。
// 编辑器预览与详情抽屉内容预览共用本组件，样式走 market.css 的 .mk-md 与 --mk-* 变量。

import {Empty} from 'antd';
import {Fragment, useMemo} from 'react';
import ReactMarkdown, {type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {parseFrontmatterBlocks} from './skillParser';

/** 预览链接口径：仅放行 http(s)、站内绝对路径与页内锚点；其余协议一律降级为纯文本。 */
const SAFE_LINK = /^(https?:\/\/|\/|#)/i;

function safeUrlTransform(url: string): string {
  return SAFE_LINK.test(url) ? url : '';
}

/** 链接降级：无 href（被 protocol 过滤）时不渲染可点击锚点。 */
const markdownComponents: Components = {
  a({href, children}) {
    return href ? (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    );
  },
};

/** frontmatter 常用键的中文标签（未登记键按原文展示）。 */
const META_LABELS: Record<string, string> = {
  name: '名称',
  'display-name': '展示名称',
  displayName: '展示名称',
  description: '描述',
  tags: '标签',
  keywords: '关键词',
  license: '许可',
  version: '版本',
  author: '作者',
};

/** frontmatter 元信息卡：展示顶层字段（tags/keywords 以 chips 呈现），样式走 market token。 */
function FrontmatterMeta({fields}: {fields: Record<string, string>}) {
  return (
    <section className="mk-md-meta" aria-label="元信息">
      <div className="mk-md-meta-head">元信息</div>
      <dl className="mk-md-meta-grid">
        {Object.entries(fields).map(([key, value]) => (
          <Fragment key={key}>
            <dt className="mk-md-meta-key">{META_LABELS[key] ?? key}</dt>
            <dd className="mk-md-meta-value">
              {key === 'tags' || key === 'keywords' ? (
                <span className="mk-md-meta-chips">
                  {splitMetaTags(value).map(tag => (
                    <span key={tag} className="mk-md-tag">{tag}</span>
                  ))}
                </span>
              ) : (
                value
              )}
            </dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

/** tags 值三种写法兼容：[a, b] / a, b / 单值（与 skillParser 同口径）。 */
function splitMetaTags(value: string): string[] {
  return value
    .trim()
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(tag => tag.trim().replace(/^['"]|['"]$/g, ''))
    .filter(tag => tag.length > 0);
}

/** Markdown 预览：frontmatter 元信息卡＋react-markdown 正文；原文 HTML 由渲染器按文本输出。 */
export default function MarketMarkdown({source}: {source: string}) {
  const {topLevel, body} = useMemo(() => parseFrontmatterBlocks(source), [source]);
  const fields = Object.keys(topLevel).length > 0 ? topLevel : null;
  return (
    <div className="mk-md">
      {fields && <FrontmatterMeta fields={fields} />}
      {body.trim() ? (
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          urlTransform={safeUrlTransform}
          components={markdownComponents}>
          {body}
        </ReactMarkdown>
      ) : (
        <Empty description="暂无内容" />
      )}
    </div>
  );
}
