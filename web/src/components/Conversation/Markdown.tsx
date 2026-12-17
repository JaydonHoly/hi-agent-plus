import { Fragment, type ReactNode } from "react";

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;
  let key = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    const boldMatch = /^\*\*([^*]+)\*\*/.exec(rest);
    if (boldMatch) {
      nodes.push(<strong key={`${keyPrefix}-b-${key++}`}>{boldMatch[1]}</strong>);
      index += boldMatch[0].length;
      continue;
    }
    const codeMatch = /^`([^`]+)`/.exec(rest);
    if (codeMatch) {
      nodes.push(<code key={`${keyPrefix}-c-${key++}`}>{codeMatch[1]}</code>);
      index += codeMatch[0].length;
      continue;
    }
    const nextBold = text.indexOf("**", index + 1);
    const nextCode = text.indexOf("`", index + 1);
    const candidates = [nextBold, nextCode].filter((value) => value !== -1);
    const next = candidates.length === 0 ? text.length : Math.min(...candidates);
    const chunk = text.slice(index, next === index ? index + 1 : next);
    nodes.push(<Fragment key={`${keyPrefix}-t-${key++}`}>{chunk}</Fragment>);
    index += chunk.length;
  }
  return nodes;
}

function renderParagraphs(source: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const blocks = source.split(/\n{2,}/);
  blocks.forEach((block, blockIndex) => {
    if (!block.trim()) return;
    const lines = block.split("\n");
    const children: ReactNode[] = [];
    lines.forEach((line, lineIndex) => {
      if (lineIndex > 0) children.push(<br key={`${keyPrefix}-br-${blockIndex}-${lineIndex}`} />);
      children.push(...renderInline(line, `${keyPrefix}-${blockIndex}-${lineIndex}`));
    });
    nodes.push(<p key={`${keyPrefix}-p-${blockIndex}`}>{children}</p>);
  });
  return nodes;
}

export function Markdown({ text }: { text: string }) {
  if (!text) return null;
  const nodes: ReactNode[] = [];
  const fence = /```([^\n]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let blockKey = 0;
  while ((match = fence.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        <Fragment key={`md-t-${blockKey}`}>
          {renderParagraphs(text.slice(lastIndex, match.index), `md-${blockKey}`)}
        </Fragment>,
      );
    }
    const code = (match[2] ?? "").replace(/\n$/, "");
    nodes.push(
      <pre key={`md-pre-${blockKey++}`}>
        <code>{code}</code>
      </pre>,
    );
    lastIndex = fence.lastIndex;
  }
  if (lastIndex < text.length) {
    nodes.push(
      <Fragment key={`md-t-${blockKey}`}>
        {renderParagraphs(text.slice(lastIndex), `md-${blockKey}`)}
      </Fragment>,
    );
  }
  if (nodes.length === 0) return <p>{text}</p>;
  return <>{nodes}</>;
}
