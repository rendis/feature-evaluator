import {
  getResponseExpressionCompletions,
  shouldAutoTriggerCompletion,
} from './response-expression-language';

import type { buildResponseExpressionCatalog } from './response-expression-language';
import type { CompletionContext } from '@codemirror/autocomplete';
import type { StringStream } from '@codemirror/language';
import type { EditorView as EditorViewInstance, ViewUpdate } from '@codemirror/view';

type Catalog = ReturnType<typeof buildResponseExpressionCatalog>;

const editorTheme = {
  '&': {
    height: '100%',
    fontSize: '13px',
    caretColor: '#e2e8f0',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, monospace',
  },
  '.cm-content': {
    minHeight: '160px',
    padding: '12px',
    color: '#e2e8f0',
    caretColor: '#e2e8f0',
  },
  '.cm-line': {
    caretColor: '#e2e8f0',
  },
  '.cm-cursor, .cm-focused .cm-cursor': {
    borderLeftColor: '#e2e8f0',
  },
  '.cm-dropCursor': {
    borderLeftColor: '#e2e8f0',
  },
  '.cm-tooltip-autocomplete': {
    border: '1px solid rgba(71, 85, 105, 0.9)',
    backgroundColor: '#020617',
  },
  '.cm-tooltip-autocomplete ul': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, monospace',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'rgba(79, 70, 229, 0.18)',
    color: '#e2e8f0',
  },
  '&.cm-focused': {
    outline: 'none',
  },
};

function tokenize(stream: StringStream) {
  if (stream.eatSpace()) {
    return null;
  }

  if (stream.match(/\{\{[^}]*\}\}/)) {
    return 'special';
  }

  if (stream.match(/"(?:[^"\\]|\\.)*"?/)) {
    return 'string';
  }

  if (stream.match(/'(?:[^'\\]|\\.)*'?/)) {
    return 'string';
  }

  if (stream.match(/-?\d+(?:\.\d+)?/)) {
    return 'number';
  }

  if (stream.match(/==|!=|>=|<=|>|</)) {
    return 'operator';
  }

  if (stream.match(/\b(?:contains|startsWith|endsWith|matches|in)\b/)) {
    return 'operator';
  }

  if (stream.match(/\b(?:and|or|not|true|false|null|nil)\b/)) {
    return 'keyword';
  }

  if (stream.match(/\b(?:len|dateBefore|dateAfter|now)\b/)) {
    return 'function';
  }

  if (stream.match(/[()[\]{}.,]/)) {
    return 'punctuation';
  }

  if (stream.match(/[A-Za-z_][A-Za-z0-9_]*/)) {
    return 'variableName';
  }

  stream.next();
  return 'invalid';
}

function complete(context: CompletionContext, getCatalog: () => Catalog) {
  const result = getResponseExpressionCompletions({
    doc: context.state.doc.toString(),
    cursor: context.pos,
    catalog: getCatalog(),
    explicit: context.explicit,
  });

  if (!result) {
    return null;
  }

  return {
    from: result.from,
    options: result.options.map((option) => ({
      label: option.label,
      detail: option.detail,
      type: option.type,
      boost: option.boost,
      apply(view: EditorViewInstance) {
        const selectionOffset = option.selectionOffset ?? option.insertText.length;
        const anchor = option.applyFrom + selectionOffset;
        view.dispatch({
          changes: {
            from: option.applyFrom,
            to: option.applyTo,
            insert: option.insertText,
          },
          selection: { anchor },
        });
        view.focus();
      },
    })),
  };
}

function updateExpression(
  update: ViewUpdate,
  onChange: (value: string) => void,
  startCompletion: (view: EditorViewInstance) => boolean,
) {
  if (update.docChanged) {
    const nextValue = update.state.doc.toString();
    onChange(nextValue);

    if (!update.view.hasFocus) {
      return;
    }

    const selection = update.state.selection.main;
    if (!selection.empty) {
      return;
    }

    const cursor = selection.head;
    if (shouldAutoTriggerCompletion(update.startState.doc.toString(), nextValue, cursor)) {
      startCompletion(update.view);
    }
  }
}

export async function createEditorView({
  parent,
  label,
  doc,
  onChange,
  getCatalog,
  onBlur,
}: {
  parent: HTMLElement;
  label: string;
  doc: string;
  onChange: (value: string) => void;
  getCatalog: () => ReturnType<typeof buildResponseExpressionCatalog>;
  onBlur: (value: string) => void;
}) {
  const [
    { autocompletion, completionKeymap, startCompletion },
    { defaultKeymap },
    { HighlightStyle, StreamLanguage, syntaxHighlighting },
    { EditorState },
    { EditorView, keymap, placeholder },
    { tags },
  ] = await Promise.all([
    import('@codemirror/autocomplete'),
    import('@codemirror/commands'),
    import('@codemirror/language'),
    import('@codemirror/state'),
    import('@codemirror/view'),
    import('@lezer/highlight'),
  ]);

  const exprLanguage = StreamLanguage.define({ token: tokenize });
  const exprHighlightStyle = HighlightStyle.define([
    { tag: tags.keyword, color: '#f472b6', fontWeight: '600' },
    { tag: tags.string, color: '#fbbf24' },
    { tag: tags.number, color: '#7dd3fc' },
    { tag: [tags.variableName, tags.special(tags.variableName)], color: '#34d399' },
    { tag: tags.function(tags.variableName), color: '#a78bfa' },
    { tag: [tags.operator, tags.punctuation], color: '#fda4af' },
    { tag: tags.invalid, color: '#fb7185', textDecoration: 'underline wavy' },
  ]);

  return new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': label }),
        exprLanguage,
        syntaxHighlighting(exprHighlightStyle, { fallback: true }),
        placeholder('response.body.results[0].approved == true'),
        keymap.of([...completionKeymap, ...defaultKeymap]),
        autocompletion({
          override: [(context) => complete(context, getCatalog)],
          activateOnTyping: false,
          maxRenderedOptions: 12,
        }),
        EditorView.domEventHandlers({
          focus(_event, view) {
            if (!view.state.doc.toString().trim()) startCompletion(view);
            return false;
          },
          blur(_event, view) {
            onBlur(view.state.doc.toString());
            return false;
          },
        }),
        EditorView.updateListener.of((update) =>
          updateExpression(update, onChange, startCompletion),
        ),
        EditorView.theme(editorTheme),
      ],
    }),
    parent,
  });
}
