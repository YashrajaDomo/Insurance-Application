// A textarea for editing JSON (admin product pricing/coverages and underwriting params):
// checks it parses, then hands the value to onSave and shows API validation errors.
import { useState } from 'react';
import { useAction } from '../hooks';
import { Button } from './Button';
import { Field } from './Field';
import { ErrorNote } from './PageState';

interface Props {
  label: string;
  value: unknown;
  onSave: (value: unknown) => Promise<unknown>;
  hint?: string;
}

export function JsonEditor({ label, value, onSave, hint }: Props) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [parseError, setParseError] = useState('');
  const { busy, error, run } = useAction();

  async function save() {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      setParseError(`Not valid JSON: ${(err as Error).message}`);
      return;
    }
    setParseError('');
    await run(() => onSave(parsed), `${label} saved.`);
  }

  return (
    <div className="json-editor">
      <Field label={label} error={parseError} hint={hint}>
        <textarea rows={12} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <ErrorNote error={error} />
      <Button onClick={save} busy={busy}>
        Save {label.toLowerCase()}
      </Button>
    </div>
  );
}
