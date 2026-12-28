import React from 'react';
import { parseRichText } from '../utils/richText';

export const RichTextView: React.FC<{ text: string; className?: string }> = ({ text, className = '' }) => {
  const segments = parseRichText(text);
  return (
    <span className={className}>
      {segments.map((seg, i) => {
        if (seg.bold) return <strong key={i} className="font-semibold text-slate-900">{seg.text}</strong>;
        if (seg.italic) return <em key={i} className="italic">{seg.text}</em>;
        if (seg.underline) return <span key={i} className="underline underline-offset-2">{seg.text}</span>;
        if (seg.sup) return <sup key={i} className="text-[0.75em]">{seg.text}</sup>;
        if (seg.sub) return <sub key={i} className="text-[0.75em]">{seg.text}</sub>;
        return <React.Fragment key={i}>{seg.text}</React.Fragment>;
      })}
    </span>
  );
};
