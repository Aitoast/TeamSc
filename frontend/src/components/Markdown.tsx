import { Fragment, type ReactNode } from "react";
import { redactInternal } from "../lib/privacy";

/**
 * Minimal, safe Markdown renderer: builds React elements only (no innerHTML),
 * redacts AI-only storage references before parsing, and maps headings below
 * the host card's own heading level so the outline stays stepped.
 */

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "code"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "p"; text: string };

function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }
    if (/^\s*```/.test(line)) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push({ kind: "code", text: buf.join("\n") });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push({ kind: "heading", level: h[1].length, text: h[2].trim() });
      i++;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+/, ""));
      blocks.push({ kind: "ul", items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ""));
      blocks.push({ kind: "ol", items });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push({ kind: "quote", text: buf.join(" ") });
      continue;
    }
    const buf: string[] = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) &&
      !/^\s*(```|>)/.test(lines[i])
    ) {
      buf.push(lines[i++].trim());
    }
    blocks.push({ kind: "p", text: buf.join(" ") });
  }
  return blocks;
}

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g;

function renderInline(text: string): ReactNode[] {
  const parts = text.split(INLINE);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1) return <code key={idx}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 3) return <strong key={idx}>{part.slice(2, -2)}</strong>;
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link) {
      const href = link[2];
      if (/^https?:\/\//i.test(href)) {
        return (
          <a key={idx} href={href} target="_blank" rel="noreferrer noopener">
            {link[1]}
          </a>
        );
      }
      return <Fragment key={idx}>{link[1]}</Fragment>;
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

export interface MarkdownProps {
  source: string;
  /** Heading level of the host container; markdown headings start one below it. */
  baseLevel?: 2 | 3 | 4;
  className?: string;
}

export function Markdown({ source, baseLevel = 3, className }: MarkdownProps) {
  const blocks = parseBlocks(redactInternal(source));
  // Normalise so the shallowest markdown heading sits one level below the host (no skipped levels).
  const minLevel = Math.min(7, ...blocks.map((b) => (b.kind === "heading" ? b.level : 7)));
  return (
    <div className={["md", className].filter(Boolean).join(" ")}>
      {blocks.map((b, idx) => {
        switch (b.kind) {
          case "heading": {
            const level = Math.min(6, baseLevel + 1 + (b.level - minLevel));
            const Tag = `h${level}` as "h3" | "h4" | "h5" | "h6";
            return (
              <Tag key={idx} className="md-heading">
                {renderInline(b.text)}
              </Tag>
            );
          }
          case "ul":
            return (
              <ul key={idx}>
                {b.items.map((it, j) => (
                  <li key={j}>{renderInline(it)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={idx}>
                {b.items.map((it, j) => (
                  <li key={j}>{renderInline(it)}</li>
                ))}
              </ol>
            );
          case "code":
            return (
              <pre key={idx}>
                <code>{b.text}</code>
              </pre>
            );
          case "quote":
            return <blockquote key={idx}>{renderInline(b.text)}</blockquote>;
          default:
            return <p key={idx}>{renderInline(b.text)}</p>;
        }
      })}
    </div>
  );
}
