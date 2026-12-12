import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AssistantAnswer from './AssistantAnswer';

describe('办案答复排版', () => {
  it('展示有层次的结论、举证清单和可横向浏览的长表', () => {
    const answer =
      '## 交付情况\n\n- **已签收**\n- 缺少对应批次\n\n| 材料 | 页码 |\n|---|---|\n| 签收单 | 3 |';
    const html = renderToStaticMarkup(createElement(AssistantAnswer, { text: answer }));
    expect(html).toContain('<h3>交付情况</h3>');
    expect(html).toContain('<li><strong>已签收</strong></li>');
    expect(html).toContain('aria-label="答复中的表格"');
    expect(html).toContain('<td>签收单</td>');
  });

  it('保留原文，不载入远程图片或执行回复中出现的 HTML', () => {
    const text =
      '<签章>\n\n<script>test()</script>\n\n![盖章页](https://example.com/private.png)\n\n[查看依据](https://example.com/source)';
    const html = renderToStaticMarkup(createElement(AssistantAnswer, { text }));
    expect(html).toContain('签章');
    expect(html).toContain('盖章页');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('private.png');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});
