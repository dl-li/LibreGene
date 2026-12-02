import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Bot, Check, ChevronDown, ChevronRight, Copy, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getMcpToken, regenerateMcpToken } from '@/tauriApi';
import { writePlainClipboard } from '../clipboardAnnotations';
import { T, useTranslation } from '@/i18n';

function CopyButton({ text }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-6 shrink-0"
      title={t('Copy')}
      onClick={() => {
        writePlainClipboard(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check className="size-3.5 text-green-500" /> : <Copy className="size-3.5" />}
    </Button>
  );
}

function Snippet({ label, text }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium">{label}</div>
        <CopyButton text={text} />
      </div>
      <pre className="max-w-full text-[11px] leading-relaxed bg-muted rounded-md p-2 overflow-x-auto whitespace-pre-wrap break-all">
        {text}
      </pre>
    </div>
  );
}

export function mcpServerConfig(port, token, requireAuth) {
  const server = {
    type: 'http',
    url: `http://127.0.0.1:${port}/mcp`,
  };
  if (requireAuth) {
    server.headers = { Authorization: `Bearer ${token || '<YOUR_TOKEN>'}` };
  }
  return JSON.stringify({ mcpServers: { libregene: server } }, null, 2);
}

export function agentPrompt(port, token, requireAuth, t) {
  const authLine = requireAuth
    ? t(
        '- **Headers**: `Authorization: Bearer {token}` (if no real token is provided, ask me for it; do not invent one)',
        { token: token || '<YOUR_TOKEN>' },
      )
    : t('- **Headers (optional)**: Omit `Authorization`; authentication is disabled.');
  return [
    t('Configure the following local HTTP MCP server for the current client:'),
    '',
    t('- **Name**: `libregene`'),
    t('- **URL**: `{url}`', { url: `http://127.0.0.1:${port}/mcp` }),
    t('- **Transport**: `streamable-http`'),
    authLine,
    t('- **Required Host header**: `{host}`', { host: `127.0.0.1:${port}` }),
    '',
    t('**Rules:**'),
    t(
      '1. **Confirm the scope**: Identify the current client. If it supports both project-level and global configuration, **stop and ask me which scope to use before making any changes**. If only one scope is supported, state it and continue. If you cannot write local configuration files, output the adapted configuration and tell me where to paste it manually.',
    ),
    t(
      "2. **Merge safely**: Prefer the native CLI or built-in tools for the selected scope. Otherwise, read before writing and follow the current client's HTTP configuration schema exactly (for example, `mcpServers`/`servers`, `url`/`serverUrl`, `type`, and `headers`). **Only add or update `libregene`; never overwrite other configuration.**",
    ),
    t(
      '3. **Validate and report**: After writing, validate the syntax. Report the modified file path, a redacted configuration snippet, and whether a reload or restart is required. Then call `list_workspace` to verify the connection.',
    ),
  ].join('\n');
}

export default function McpGuideDialog({ open, onOpenChange, mcpConfig, onMcpConfigChange }) {
  const { t } = useTranslation();
  const [guideOpen, setGuideOpen] = useState(false);
  const [token, setToken] = useState('');
  useEffect(() => {
    if (!open) return;
    getMcpToken()
      .then((r) => setToken(r?.token ?? ''))
      .catch(() => {});
  }, [open]);
  const handleRegenerate = () => {
    regenerateMcpToken()
      .then((r) => setToken(r?.token ?? ''))
      .catch(() => {});
  };
  const enabled = Boolean(mcpConfig?.enabled);
  const port = mcpConfig?.port ?? 8766;
  const requireAuth = mcpConfig?.requireAuth !== false;
  // Port edits stay local until blur/Enter; committing on every keystroke
  // would restart the backend server per key and can strand it on a
  // half-typed port (<1024 bind failures flip enabled off server-side).
  const [portDraft, setPortDraft] = useState(String(port));
  useEffect(() => {
    setPortDraft(String(port));
  }, [port]);
  const commitPort = () => {
    const v = parseInt(portDraft, 10);
    if (!isNaN(v) && v >= 1 && v <= 65535) {
      if (v !== port) onMcpConfigChange?.({ ...mcpConfig, port: v });
    } else {
      setPortDraft(String(port));
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="grid-cols-1 sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot className="size-4 text-muted-foreground" />
            <T>{'MCP Server'}</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              {'Let an LLM agent read and edit LibreGene projects via the Model Context Protocol.'}
            </T>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Checkbox
                id="mcp-guide-enabled"
                checked={enabled}
                onCheckedChange={(v) => onMcpConfigChange?.({ ...mcpConfig, enabled: Boolean(v) })}
              />
              <Label htmlFor="mcp-guide-enabled" className="cursor-pointer text-sm font-normal">
                <T>{'Enable MCP server'}</T>
              </Label>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              <T>{'Available only on this computer (127.0.0.1).'}</T>
            </p>
            <div className="flex items-center gap-2">
              <Label className="text-sm text-muted-foreground shrink-0">
                <T>{'Port'}</T>
              </Label>
              <Input
                className="w-20 h-8 px-2 py-0 text-sm text-right font-mono"
                type="number"
                min="1"
                max="65535"
                value={portDraft}
                disabled={!enabled}
                onChange={(e) => setPortDraft(e.target.value)}
                onBlur={commitPort}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitPort();
                }}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="mcp-guide-require-auth"
                  checked={requireAuth}
                  disabled={!enabled}
                  onCheckedChange={(v) =>
                    onMcpConfigChange?.({ ...mcpConfig, requireAuth: Boolean(v) })
                  }
                />
                <Label
                  htmlFor="mcp-guide-require-auth"
                  className="cursor-pointer text-sm font-normal"
                >
                  <T>{'Require access token'}</T>
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Label className="text-sm text-muted-foreground shrink-0">
                  <T>{'Access token'}</T>
                </Label>
                <code className="flex-1 min-w-0 truncate text-[11px] font-mono bg-muted rounded px-2 py-1 select-all">
                  {token || '…'}
                </code>
                <CopyButton text={token} />
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  title={t('Regenerate token')}
                  onClick={handleRegenerate}
                >
                  <RefreshCw className="size-3.5" />
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {requireAuth ? (
                  <T>
                    {
                      'Required on every request. Regenerating immediately invalidates the old token.'
                    }
                  </T>
                ) : (
                  <T>{'Token verification is off; the Host check remains enabled.'}</T>
                )}
              </p>
            </div>
          </div>

          <Separator />

          <div>
            <button
              type="button"
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              onClick={() => setGuideOpen(!guideOpen)}
            >
              {guideOpen ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
              <T>{'How to connect your agent'}</T>
            </button>
            {guideOpen && (
              <div className="space-y-3 mt-3">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {enabled ? (
                    <T>
                      {
                        'Copy the JSON configuration below, or send the prompt to your agent to configure the connection.'
                      }
                    </T>
                  ) : (
                    <T>
                      {'Enable the server above, then copy the JSON configuration or prompt below.'}
                    </T>
                  )}
                </p>
                <Snippet
                  label={t('JSON configuration')}
                  text={mcpServerConfig(port, token, requireAuth)}
                />
                <Snippet
                  label={t('Agent setup prompt')}
                  text={agentPrompt(port, token, requireAuth, t)}
                />
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">
              <T>{'Close'}</T>
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
