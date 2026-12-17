import { attachmentLabel } from "../../core/format.ts";
import type { UserEntry } from "../../core/transcript.ts";
import { Icon } from "../Icons.tsx";

function attachmentNames(attachments: unknown[]): string[] {
  const names: string[] = [];
  for (const item of attachments) {
    const label = attachmentLabel(item);
    if (label) names.push(label);
  }
  return names;
}

export function UserMessage({ entry }: { entry: UserEntry }) {
  const names = attachmentNames(entry.attachments);
  return (
    <div className="message user">
      <div className="user-bubble">
        {entry.text}
        {names.length > 0 ? (
          <div className="bubble-attachments">
            {names.map((name, index) => (
              <span className="bubble-attachment" key={`${index}-${name}`}>
                <Icon name="file" />
                <span>{name}</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
