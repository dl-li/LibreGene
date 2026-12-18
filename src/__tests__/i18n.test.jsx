import { afterEach, describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { I18nProvider, T, translate } from '../i18n';
import { localizeSessionText } from '../i18n/sessionText';
import { agentPrompt, mcpServerConfig } from '../dialogs/McpGuideDialog';
import { ContextMenuLeaf } from '../components/ContextMenuHost';

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

afterEach(() => {
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
  } else {
    delete globalThis.localStorage;
  }
});

function renderWithStoredLanguage(language) {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => (key === 'language' ? language : null),
      setItem: () => {},
    },
  });
  return renderToString(
    <I18nProvider>
      <T>Open File</T>
    </I18nProvider>,
  );
}

describe('i18n', () => {
  it('renders both stored language choices', () => {
    expect(renderWithStoredLanguage('zh')).toBe('打开文件');
    expect(renderWithStoredLanguage('en')).toBe('Open File');
  });

  it('uses AI agent terminology and localizes audited UI labels', () => {
    expect(translate('en', 'Connect an AI agent via MCP')).toBe('Connect an AI agent via MCP');
    expect(translate('zh', 'Connect an AI agent via MCP')).toBe('通过 MCP 连接 AI Agent');
    expect(translate('zh', 'MCP Server (AI agent)')).toBe('MCP 服务器（AI Agent）');
    expect(translate('zh', 'Multiple Sequence Alignment')).toBe('多序列比对');
    expect(translate('zh', 'Peptide')).toBe('多肽');
    expect(translate('zh', 'Agent')).toBe('AI Agent');
    expect(translate('zh', 'Consensus')).toBe('共识序列');
    expect(translate('zh', 'REF')).toBe('参考');
    expect(translate('zh', 'Seed-and-Extend')).toBe('种子延伸');
  });

  it('interpolates localized values', () => {
    expect(translate('zh', 'Add {count} feature(s)', { count: 3 })).toBe('添加 3 个特征');
    expect(translate('en', 'Add {count} feature(s)', { count: 3 })).toBe('Add 3 feature(s)');
  });

  it('uses non-destructive refresh wording', () => {
    expect(translate('zh', 'Refresh')).toBe('刷新');
    expect(translate('zh', 'Refresh the app?')).toBe('刷新应用？');
    expect(translate('zh', 'This will refresh the page. Unsaved changes will be preserved.')).toBe(
      '将刷新页面，未保存的更改会保留。',
    );
  });

  it('localizes regular context-menu items', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key) => (key === 'language' ? 'zh' : null),
        setItem: () => {},
      },
    });
    const html = renderToString(
      <I18nProvider>
        <ContextMenuLeaf item={{ label: 'Edit Feature…' }} />
      </I18nProvider>,
    );
    expect(html).toContain('编辑特征…');
    expect(html).not.toContain('Edit Feature…');
  });

  it('localizes session summaries without changing names or coordinates', () => {
    const t = (text, values) => translate('zh', text, values);
    expect(localizeSessionText(t, 'Added feature ‘GFP’ (CDS, 2–6)')).toBe(
      '添加特征“GFP”（CDS，2–6）',
    );
    expect(localizeSessionText(t, 'Changed topology to linear')).toBe('拓扑改为线性');
  });

  it('generates localized MCP prompts from the current connection settings', () => {
    const english = agentPrompt(8766, 'secret', true, (text, values) =>
      translate('en', text, values),
    );
    expect(english).toBe(`Configure the following local HTTP MCP server for the current client:

- **Name**: \`libregene\`
- **URL**: \`http://127.0.0.1:8766/mcp\`
- **Transport**: \`streamable-http\`
- **Headers**: \`Authorization: Bearer secret\` (if no real token is provided, ask me for it; do not invent one)
- **Required Host header**: \`127.0.0.1:8766\`

**Rules:**
1. **Confirm the scope**: Identify the current client. If it supports both project-level and global configuration, **stop and ask me which scope to use before making any changes**. If only one scope is supported, state it and continue. If you cannot write local configuration files, output the adapted configuration and tell me where to paste it manually.
2. **Merge safely**: Prefer the native CLI or built-in tools for the selected scope. Otherwise, read before writing and follow the current client's HTTP configuration schema exactly (for example, \`mcpServers\`/\`servers\`, \`url\`/\`serverUrl\`, \`type\`, and \`headers\`). **Only add or update \`libregene\`; never overwrite other configuration.**
3. **Validate and report**: After writing, validate the syntax. Report the modified file path, a redacted configuration snippet, and whether a reload or restart is required. Then call \`list_workspace\` to verify the connection.`);

    const chinese = agentPrompt(8766, 'secret', true, (text, values) =>
      translate('zh', text, values),
    );
    expect(chinese).toBe(`请为当前客户端配置以下本地 HTTP MCP Server：

- **名称**：\`libregene\`
- **URL**：\`http://127.0.0.1:8766/mcp\`
- **协议**：\`streamable-http\`
- **请求头**：\`Authorization: Bearer secret\`（若未提供真实令牌，请向我索取，禁止编造）
- **必需的 Host 标头**：\`127.0.0.1:8766\`

**执行规则：**
1. **确认作用域**：识别当前客户端。若同时支持**项目级**与**全局**配置，**必须先停下来询问我选择哪一种，待我回复后再执行修改**。仅支持单一级别则直接说明并继续；无本地写权限则输出适配配置并告知手动粘贴位置。
2. **安全合并**：优先使用原生 CLI/内置工具按所选作用域添加；否则先读后写，严格对齐当前客户端的 HTTP 字段规范（如 \`mcpServers\`/\`servers\`、\`url\`/\`serverUrl\`、\`type\`、\`headers\`）。**仅增量添加或更新 \`libregene\`，严禁覆盖其他配置。**
3. **校验反馈**：写入后校验语法，汇报修改的文件路径、脱敏后的配置片段，以及是否需要重载/重启生效。然后调用 \`list_workspace\` 验证连接。`);

    const noAuth = agentPrompt(9000, 'secret', false, (text, values) =>
      translate('zh', text, values),
    );
    expect(noAuth).toContain('http://127.0.0.1:9000/mcp');
    expect(noAuth).toContain('省略 `Authorization`；鉴权已关闭。');
    expect(noAuth).not.toContain('Bearer secret');
  });

  it('generates MCP JSON with headers only when authentication is required', () => {
    expect(JSON.parse(mcpServerConfig(8766, 'secret', true))).toEqual({
      mcpServers: {
        libregene: {
          type: 'http',
          url: 'http://127.0.0.1:8766/mcp',
          headers: { Authorization: 'Bearer secret' },
        },
      },
    });
    expect(JSON.parse(mcpServerConfig(9000, 'secret', false))).toEqual({
      mcpServers: {
        libregene: {
          type: 'http',
          url: 'http://127.0.0.1:9000/mcp',
        },
      },
    });
  });
});
