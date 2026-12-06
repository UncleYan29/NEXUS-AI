import React, { useState } from 'react';
import { Check, Copy, Terminal } from 'lucide-react';

interface MarkdownRendererProps {
  content: string;
}

interface CodeBlockProps {
  language: string;
  code: string;
}

const FencedCodeBlock: React.FC<CodeBlockProps> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // ignore clipboard restriction
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-lg border border-[#1d3f70]/85 bg-[#030815]/90 shadow-inner">
      <div className="flex items-center justify-between border-b border-[#142b50] bg-[#061024]/95 px-3 py-1.5 text-[10px]">
        <div className="flex items-center gap-1.5 font-mono-tabular font-semibold uppercase tracking-wider text-sky-300">
          <Terminal className="h-3 w-3 text-cyan-400" />
          <span>{language || 'code'}</span>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={`Copy ${language || 'code'} block`}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-[#102447] hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="studio-scroll overflow-x-auto p-3 font-mono-tabular text-[11.5px] leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
};

function renderInlineSegments(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    const k = `${keyPrefix}-${partIdx++}`;
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={k}
          className="rounded border border-[#1d3d6e] bg-[#07142b] px-1.5 py-0.5 font-mono-tabular text-[11px] text-cyan-300"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={k} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={k} className="italic text-slate-200">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (match[2] && match[3]) {
      const href = match[3];
      nodes.push(
        <a
          key={k}
          href={href}
          target="_blank"
          rel="noreferrer"
          className="text-sky-300 underline decoration-sky-400/50 underline-offset-2 hover:text-cyan-200"
        >
          {match[2]}
        </a>,
      );
    }
    lastIdx = match.index + token.length;
  }
  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function renderProseBlock(block: string, blockKey: string): React.ReactNode {
  const lines = block.split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Headings (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls =
        level === 1
          ? 'mt-2 mb-1 text-[15px] font-semibold text-white'
          : level === 2
            ? 'mt-2 mb-1 text-[13.5px] font-semibold text-sky-300'
            : 'mt-1.5 mb-0.5 text-[12.5px] font-semibold text-cyan-200';
      elements.push(
        <div key={`${blockKey}-h-${i}`} className={cls}>
          {renderInlineSegments(headingMatch[2], `${blockKey}-h-${i}`)}
        </div>,
      );
      i++;
      continue;
    }

    // Bullet lists (- or *)
    if (/^[-*]\s+/.test(trimmed)) {
      const listItems: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        listItems.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i++;
      }
      elements.push(
        <ul key={`${blockKey}-ul-${i}`} className="my-1.5 list-disc space-y-1 pl-5 text-[12.5px] text-slate-100">
          {listItems.map((item, idx) => (
            <li key={`${blockKey}-li-${idx}`}>
              {renderInlineSegments(item, `${blockKey}-li-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Numbered lists (1. 2.)
    if (/^\d+\.\s+/.test(trimmed)) {
      const listItems: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        listItems.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      elements.push(
        <ol key={`${blockKey}-ol-${i}`} className="my-1.5 list-decimal space-y-1 pl-5 text-[12.5px] text-slate-100">
          {listItems.map((item, idx) => (
            <li key={`${blockKey}-oli-${idx}`}>
              {renderInlineSegments(item, `${blockKey}-oli-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      elements.push(
        <blockquote
          key={`${blockKey}-q-${i}`}
          className="my-1.5 border-l-2 border-sky-400/70 pl-3 text-[12px] italic text-slate-200"
        >
          {renderInlineSegments(quoteLines.join(' '), `${blockKey}-q-${i}`)}
        </blockquote>,
      );
      continue;
    }

    // Regular paragraph lines grouped together
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s+|[-*]\s+|\d+\.\s+|>\s?)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    elements.push(
      <p key={`${blockKey}-p-${i}`} className="my-1 whitespace-pre-wrap text-[12.5px] leading-[1.62] text-slate-100 first:mt-0 last:mb-0">
        {renderInlineSegments(paraLines.join('\n'), `${blockKey}-p-${i}`)}
      </p>,
    );
  }

  return elements;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({ content }) => {
  const segments: Array<{ kind: 'text'; text: string } | { kind: 'code'; lang: string; code: string }> = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: 'text', text: content.slice(lastIndex, match.index) });
    }
    segments.push({
      kind: 'code',
      lang: match[1] || 'code',
      code: match[2].replace(/\n$/, ''),
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < content.length) {
    segments.push({ kind: 'text', text: content.slice(lastIndex) });
  }

  if (segments.length === 0) {
    return null;
  }

  return (
    <div className="space-y-1">
      {segments.map((seg, idx) =>
        seg.kind === 'code' ? (
          <FencedCodeBlock key={`code-${idx}`} language={seg.lang} code={seg.code} />
        ) : (
          <React.Fragment key={`prose-${idx}`}>
            {renderProseBlock(seg.text, `prose-${idx}`)}
          </React.Fragment>
        ),
      )}
    </div>
  );
};
