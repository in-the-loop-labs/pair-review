// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest';
import { extractJSON, sanitizeControlCharactersInStrings, repairUnescapedQuotes } from '../../src/utils/json-extractor.js';

describe('extractJSON', () => {
  describe('empty/null input', () => {
    it('should return failure for null input', () => {
      const result = extractJSON(null, 'test');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Empty response');
    });

    it('should return failure for undefined input', () => {
      const result = extractJSON(undefined, 'test');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Empty response');
    });

    it('should return failure for empty string', () => {
      const result = extractJSON('', 'test');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Empty response');
    });

    it('should return failure for whitespace-only string', () => {
      const result = extractJSON('   \n\t  ', 'test');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Empty response');
    });
  });

  describe('pure JSON response', () => {
    it('should parse a simple JSON object', () => {
      const json = '{"level": 2, "suggestions": []}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ level: 2, suggestions: [] });
    });

    it('should parse JSON with whitespace padding', () => {
      const json = '  \n  {"level": 1, "suggestions": [{"file": "a.js"}]}  \n  ';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(1);
      expect(result.data.suggestions).toHaveLength(1);
    });

    it('should parse a JSON array', () => {
      const json = '[{"id": 1}, {"id": 2}]';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data).toEqual([{ id: 1 }, { id: 2 }]);
    });

    it('should parse deeply nested JSON', () => {
      const nested = {
        level: 3,
        suggestions: [{
          file: 'test.js',
          details: {
            context: {
              before: { lines: [1, 2, 3] },
              after: { lines: [4, 5, 6] }
            },
            metadata: { tags: ['bug', 'critical'] }
          }
        }]
      };
      const result = extractJSON(JSON.stringify(nested), 'test');
      expect(result.success).toBe(true);
      expect(result.data).toEqual(nested);
    });
  });

  describe('JSON with text preamble (the main bug case)', () => {
    it('should extract JSON after simple preamble text', () => {
      const text = 'Now I have a thorough understanding of the changes. Let me produce the review.\n\n' +
        '{"level": 2, "suggestions": [{"file": "test.js", "line": 1, "type": "bug"}]}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(2);
      expect(result.data.suggestions).toHaveLength(1);
    });

    it('should extract JSON after preamble containing curly braces', () => {
      const text = 'I see the function handleEvent(event) { could be improved. ' +
        'Also the config = {} initialization looks wrong.\n\n' +
        '{"level": 2, "suggestions": [{"file": "test.js", "line": 5, "type": "improvement"}]}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(2);
      expect(result.data.suggestions).toHaveLength(1);
      expect(result.data.suggestions[0].type).toBe('improvement');
    });

    it('should extract JSON after preamble with multiple brace pairs', () => {
      const text = 'Looking at function() { if (x) { while (true) { doStuff() } } } ' +
        'and also obj = { a: { b: 1 } }\n\n' +
        '{"level": 1, "suggestions": [{"file": "a.js", "line": 10, "type": "bug"}]}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(1);
    });

    it('should extract JSON after preamble with backtick code blocks containing braces', () => {
      const text = 'The code uses `const obj = { key: value }` pattern and `if (cond) { return }` flow.\n\n' +
        '{"level": 2, "suggestions": []}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(2);
    });

    it('should extract JSON after multi-line preamble', () => {
      const text = 'I have analyzed the changes carefully.\n' +
        'Here are the key findings:\n' +
        '1. The error handling is incomplete\n' +
        '2. The function uses { incorrectly\n' +
        '3. The config object { key: val } should be refactored\n\n' +
        '{"suggestions": [{"file": "main.js", "line": 42, "type": "bug", "title": "Missing error handling"}]}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions).toHaveLength(1);
      expect(result.data.suggestions[0].title).toBe('Missing error handling');
    });
  });

  describe('JSON wrapped in markdown code blocks', () => {
    it('should extract JSON from ```json code block', () => {
      const text = 'Here is the review:\n\n```json\n{"level": 1, "suggestions": []}\n```\n\nDone.';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ level: 1, suggestions: [] });
    });

    it('should extract JSON from generic ``` code block', () => {
      const text = 'Review:\n\n```\n{"level": 2, "suggestions": [{"file": "a.js"}]}\n```';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(2);
    });

    it('should prefer ```json block over surrounding text', () => {
      const text = 'Some text with {"noise": true} in it.\n\n' +
        '```json\n{"level": 3, "suggestions": [{"file": "real.js"}]}\n```\n\n' +
        'More text with {"more": "noise"}.';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(3);
      expect(result.data.suggestions[0].file).toBe('real.js');
    });
  });

  describe('large responses', () => {
    it('should handle JSON larger than 100K characters', () => {
      const suggestions = [];
      for (let i = 0; i < 500; i++) {
        suggestions.push({
          file: `src/module-${i}.js`,
          line: i + 1,
          type: 'improvement',
          title: 'Consider improving pattern ' + 'x'.repeat(100),
          description: 'Detailed explanation ' + 'y'.repeat(200),
          suggestion: 'Use this approach instead: ' + 'z'.repeat(200),
          confidence: 0.85
        });
      }
      const json = JSON.stringify({ level: 2, suggestions });
      expect(json.length).toBeGreaterThan(100000);

      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions).toHaveLength(500);
    });

    it('should handle large JSON with preamble (> 100K chars)', () => {
      const suggestions = [];
      for (let i = 0; i < 500; i++) {
        suggestions.push({
          file: `src/module-${i}.js`,
          line: i + 1,
          type: 'bug',
          title: 'Fix ' + 'a'.repeat(100),
          description: 'b'.repeat(200)
        });
      }
      const json = JSON.stringify({ level: 2, suggestions });
      const preamble = 'Here is my thorough analysis of all the changes.\n\n';
      const text = preamble + json;
      expect(json.length).toBeGreaterThan(100000);

      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions).toHaveLength(500);
    });

    it('should handle large JSON with preamble containing braces (> 100K chars)', () => {
      const suggestions = [];
      for (let i = 0; i < 500; i++) {
        suggestions.push({
          file: `src/module-${i}.js`,
          line: i + 1,
          type: 'bug',
          title: 'Fix ' + 'a'.repeat(100),
          description: 'b'.repeat(200)
        });
      }
      const json = JSON.stringify({ level: 2, suggestions });
      const preamble = 'The function foo() { bar() } needs work.\n\n';
      const text = preamble + json;
      expect(json.length).toBeGreaterThan(100000);

      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions).toHaveLength(500);
    });
  });

  describe('invalid/malformed JSON', () => {
    it('should return failure for plain text', () => {
      const result = extractJSON('Just some plain text with no JSON at all.', 'test');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Failed to extract JSON');
    });

    it('should return failure for truncated JSON', () => {
      const result = extractJSON('{"level": 2, "suggestions": [{"file": "test.js"', 'test');
      expect(result.success).toBe(false);
    });

    it('should return failure for malformed JSON with unbalanced braces', () => {
      const result = extractJSON('{"broken json', 'test');
      expect(result.success).toBe(false);
    });

    it('should return failure for text with only opening braces', () => {
      const result = extractJSON('some text { with { braces but no closing', 'test');
      expect(result.success).toBe(false);
    });

    it('should extract valid JSON even when followed by garbage', () => {
      // Note: first-to-last-brace strategy would fail here, but anchor strategy handles it
      const text = '{"level": 1, "suggestions": []} some trailing text';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(1);
    });
  });

  describe('edge cases with special characters', () => {
    it('should handle JSON with escaped quotes in strings', () => {
      const json = '{"title": "Fix the \\"broken\\" function", "suggestions": []}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.title).toBe('Fix the "broken" function');
    });

    it('should handle JSON with braces inside string values', () => {
      const json = JSON.stringify({
        suggestions: [{
          file: 'test.js',
          title: 'Fix { brace } handling',
          description: 'The code uses obj = { a: 1 } incorrectly',
          suggestion: 'if (cond) { return; }'
        }]
      });
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].title).toBe('Fix { brace } handling');
    });

    it('should handle JSON with newlines in string values', () => {
      const json = JSON.stringify({
        suggestions: [{
          description: 'Line 1\nLine 2\nLine 3'
        }]
      });
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].description).toContain('Line 1');
    });

    it('should handle JSON with unicode characters', () => {
      const json = JSON.stringify({
        suggestions: [{
          title: 'Fix unicode handling \u2026 \u2019 \u201c'
        }]
      });
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
    });

    it('should handle JSON with backslashes in strings', () => {
      const json = JSON.stringify({
        suggestions: [{
          title: 'Fix path: C:\\Users\\test\\file.js'
        }]
      });
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].title).toContain('C:\\Users\\test\\file.js');
    });
  });

  describe('known JSON anchor patterns', () => {
    it('should find JSON anchored by {"level":', () => {
      const text = 'Here is some discussion about { stuff }.\n\n{"level": 2, "suggestions": []}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(2);
    });

    it('should find JSON anchored by {"suggestions":', () => {
      const text = 'Analysis of function() { return x; }\n\n{"suggestions": [{"file": "a.js"}]}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions).toHaveLength(1);
    });

    it('should find JSON anchored by {"summary":', () => {
      const text = 'Looking at the { config } object.\n\n{"summary": "Good overall", "score": 8}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.summary).toBe('Good overall');
    });

    it('should find JSON anchored by {"overview":', () => {
      const text = 'The obj = {} needs work.\n\n{"overview": "Major refactoring needed"}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.overview).toBe('Major refactoring needed');
    });

    it('should find JSON anchored by {"fileLevelSuggestions":', () => {
      const text = 'Check function() { }\n\n{"fileLevelSuggestions": [{"file": "b.js"}]}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.fileLevelSuggestions).toHaveLength(1);
    });
  });

  describe('forward scan strategy', () => {
    it('should find JSON after multiple invalid brace pairs in preamble', () => {
      // This tests the forward scan: multiple { in preamble, none forming valid JSON,
      // then the actual JSON appears later
      const text = 'func() { } obj = { a } map = { b: c }\n\n{"level": 1, "suggestions": []}';
      const result = extractJSON(text, 'test');
      expect(result.success).toBe(true);
      expect(result.data.level).toBe(1);
    });
  });

  describe('bracket-matching strategy', () => {
    it('should handle JSON with braces inside strings via bracket matching', () => {
      // Bracket matching with string-awareness is needed here
      const json = '{"code": "function() { if (x) { return } }", "valid": true}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.valid).toBe(true);
    });
  });

  describe('result structure', () => {
    it('should return success: true and data on success', () => {
      const result = extractJSON('{"ok": true}', 'test');
      expect(result).toHaveProperty('success', true);
      expect(result).toHaveProperty('data');
      expect(result.data.ok).toBe(true);
    });

    it('should return success: false and error on failure', () => {
      const result = extractJSON('no json here', 'test');
      expect(result).toHaveProperty('success', false);
      expect(result).toHaveProperty('error');
      expect(typeof result.error).toBe('string');
    });

    it('should include response preview on failure', () => {
      const result = extractJSON('this is not json at all', 'test');
      expect(result).toHaveProperty('response');
      expect(result.response).toContain('this is not json');
    });
  });

  // Regression tests for issue #560: consolidation responses embedding code
  // snippets with raw (unescaped) control characters inside string literals
  // caused every extraction strategy to fail, silently dropping all suggestions.
  describe('unescaped control characters in string literals (issue #560)', () => {
    it('should recover JSON with a raw newline inside a string value', () => {
      const json = '{"suggestions": [{"file": "a.py", "line": 177, "description": "Use:\ndelete()"}], "summary": "ok"}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions).toHaveLength(1);
      expect(result.data.suggestions[0].description).toBe('Use:\ndelete()');
      expect(result.data.summary).toBe('ok');
    });

    it('should recover JSON with raw tabs and carriage returns inside string values', () => {
      const json = '{"suggestions": [{"title": "a\tb\rc"}]}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].title).toBe('a\tb\rc');
    });

    it('should recover JSON with other raw control characters inside string values', () => {
      const json = '{"title": "a\u0000b\u001fc"}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.title).toBe('a\u0000b\u001fc');
    });

    it('should recover a code-block-wrapped JSON containing a raw newline in a string', () => {
      const response = 'Here is the result:\n```json\n{"suggestions": [{"description": "line1\nline2"}]}\n```\nDone.';
      const result = extractJSON(response, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].description).toBe('line1\nline2');
    });

    it('should recover JSON with a raw newline when preceded by prose preamble', () => {
      const response = 'The consolidated review follows.\n{"suggestions": [{"description": "before\nafter"}], "summary": "s"}';
      const result = extractJSON(response, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].description).toBe('before\nafter');
    });

    it('should not corrupt properly escaped sequences in string values', () => {
      // Contains a properly escaped newline AND a raw newline in the same string
      const json = '{"description": "escaped\\nvalue\nraw"}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.description).toBe('escaped\nvalue\nraw');
    });

    it('should handle escaped quotes and backslashes around raw control characters', () => {
      const json = '{"description": "say \\"hi\\" \\\\path\nnext"}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.description).toBe('say "hi" \\path\nnext');
    });
  });

  describe('sanitizeControlCharactersInStrings', () => {
    it('should escape control characters only inside string literals', () => {
      const input = '{\n  "a": "x\ny"\n}';
      const output = sanitizeControlCharactersInStrings(input);
      // Structural newlines (outside strings) are untouched; in-string newline is escaped
      expect(output).toBe('{\n  "a": "x\\ny"\n}');
      expect(JSON.parse(output)).toEqual({ a: 'x\ny' });
    });

    it('should leave already-valid JSON unchanged', () => {
      const input = '{"a": "x\\ny", "b": [1, 2]}';
      expect(sanitizeControlCharactersInStrings(input)).toBe(input);
    });

    it('should escape uncommon control characters as unicode escapes', () => {
      const input = '{"a": "x\u0001y"}';
      const output = sanitizeControlCharactersInStrings(input);
      expect(output).toBe('{"a": "x\\u0001y"}');
      expect(JSON.parse(output)).toEqual({ a: 'x\u0001y' });
    });

    it('should not treat an escaped quote as the end of a string', () => {
      const input = '{"a": "he said \\"hi\\"\nnext"}';
      const output = sanitizeControlCharactersInStrings(input);
      expect(JSON.parse(output)).toEqual({ a: 'he said "hi"\nnext' });
    });

    it('should repair a raw control character immediately following a backslash', () => {
      // String value contains a trailing backslash followed by a raw newline:
      // the dangling backslash must be doubled and the newline escaped.
      const input = '{"a": "x\\\ny"}';
      const output = sanitizeControlCharactersInStrings(input);
      // Parsed value is backslash + newline
      expect(JSON.parse(output)).toEqual({ a: 'x\\\ny' });
    });
  });

  // Issue #561: an unescaped " inside a string literal ends the string early,
  // so JSON.parse fails on the prose that follows ("Expected ',' or ']' after
  // array element") and every extraction strategy fails.
  describe('unescaped quotes in string literals (issue #561)', () => {
    const makeSuggestions = (count) => Array.from({ length: count }, (_, i) => ({
      file: `src/file${i}.js`,
      line: i + 1,
      type: 'bug',
      title: `Issue ${i}`,
      description: `Description of issue ${i} with "escaped quotes" and enough text to be realistic.`,
    }));

    it('should recover the full array when one description in a large suggestions array has an unescaped quote', () => {
      const suggestions = makeSuggestions(150);
      const valid = JSON.stringify({ level: 'orchestrated', suggestions, summary: 'done' });
      // Corrupt one description mid-array: replace its escaped quotes with raw ones
      const target = 'Description of issue 75 with \\"escaped quotes\\"';
      const corrupted = valid.replace(target, 'Description of issue 75 with "escaped quotes"');
      expect(corrupted).not.toBe(valid);
      expect(() => JSON.parse(corrupted)).toThrow(/after (array element|property value)/);

      const result = extractJSON(corrupted, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions).toHaveLength(150);
      expect(result.data.suggestions[75].description).toBe(suggestions[75].description);
      expect(result.data).toEqual({ level: 'orchestrated', suggestions, summary: 'done' });
    });

    it('should recover a quote followed by a comma in prose', () => {
      const json = '{"suggestions": [{"description": "the helper "parseFoo", which is unused", "line": 3}]}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0]).toEqual({ description: 'the helper "parseFoo", which is unused', line: 3 });
    });

    it('should recover an unescaped quote inside an array of strings', () => {
      const json = '{"summary": "ok", "notes": ["rename "foo" to bar", "second"]}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.notes).toEqual(['rename "foo" to bar', 'second']);
    });

    it('should recover an unescaped quote with prose preamble', () => {
      const response = 'Here is my {careful} analysis:\n{"level": 2, "suggestions": [{"description": "a 5" monitor"}]}\nThanks!';
      const result = extractJSON(response, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].description).toBe('a 5" monitor');
    });

    it('should recover a response with both an unescaped quote and a raw control character', () => {
      const json = '{"suggestions": [{"description": "call "foo" here:\nfoo()", "line": 1}, {"description": "tab\there"}]}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions).toEqual([
        { description: 'call "foo" here:\nfoo()', line: 1 },
        { description: 'tab\there' },
      ]);
    });

    it('should recover pretty-printed JSON with an unescaped quote', () => {
      // An odd number of bad quotes flips the control-character sanitizer's
      // in-string state, so it must not be what the quote repair works on
      const expected = { suggestions: [{ description: 'a 5" monitor', line: 1 }, { description: 'ok', line: 2 }] };
      const pretty = JSON.stringify(expected, null, 2).replace('5\\"', '5"');
      const result = extractJSON(pretty, 'test');
      expect(result.success).toBe(true);
      expect(result.data).toEqual(expected);
    });

    it('should recover pretty-printed JSON with an unescaped quote and a later raw newline', () => {
      const expected = { suggestions: [{ description: 'a 5" monitor', line: 1 }, { description: 'o\nk', line: 2 }] };
      const pretty = JSON.stringify(expected, null, 2).replace('5\\"', '5"').replace('o\\nk', 'o\nk');
      const result = extractJSON(pretty, 'test');
      expect(result.success).toBe(true);
      expect(result.data).toEqual(expected);
    });

    it.each([
      ['unquoted', ', ', 'line:3'],
      ['unquoted with a string value', ', ', 'title:"next"'],
      ['unquoted with a spaced string value', ', ', 'title: "next"'],
      ['unquoted with an empty string value', ', ', 'title:""'],
      ['unquoted with a string value after a missing comma', ' ', 'title:"next"'],
      ['unquoted with a spaced string value after a missing comma', ' ', 'title: "next"'],
      ['unquoted with a string value on the next line', ',\n  ', 'title:"next"'],
      ['single-quoted', ', ', "'line':3"],
      ['backticked', ', ', '`line`: 3'],
      ['unquoted after a missing comma', ' ', 'line:3'],
      ['single-quoted after a missing comma', ' ', "'line':3"],
      ['backticked after a missing comma', ' ', '`line`: 3'],
      ['missing its opening quote', ', ', 'line":3'],
      ['missing its opening quote after a missing comma', ' ', 'line":3'],
      ['missing its opening quote, with a string value', ', ', 'kind":"x"'],
      ['double-quoted after a missing comma', ' ', '"line":3'],
      ['mixed-quoted', ', ', '\'line":3'],
    ])('should not fold fields into a string when a key is %s', (_, sep, key) => {
      const json = `{"suggestions":[{"file":"a.js","type":"bug","description":"text"${sep}${key},"title":"next"}]}`;
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(false);
    });

    it('should not fold a bare string-valued key into a string in a minimal object', () => {
      const json = '{"a":"x" b:"y"}';
      expect(extractJSON(json, 'test').success).toBe(false);
      const repaired = repairUnescapedQuotes(json);
      expect(repaired.data).toBeNull();
      expect(repaired.repairs).toBe(0);
    });

    it('should still repair a string whose prose ends in a colon', () => {
      const json = '{"suggestions": [{"description": "rename "foo" as follows:", "line": 1}]}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].description).toBe('rename "foo" as follows:');
    });

    it('should still repair a quote followed by a comma and prose containing a colon later', () => {
      const json = '{"suggestions": [{"description": "see "foo", then note: bar", "line": 1}]}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].description).toBe('see "foo", then note: bar');
    });

    it.each([
      'In "config.js" set mode: "strict" here',
      'In "config.js" use values like: "a" or "b" here',
    ])('should repair quoted prose after a colon: %s', (description) => {
      const json = `{"suggestions":[{"description":"${description}","line":1}]}`;
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0]).toEqual({ description, line: 1 });
    });

    it('should keep a shell line continuation alongside an unescaped quote and raw newlines', () => {
      const expected = { suggestions: [{ description: 'a 5" panel\nrun:\ncmd \\\n  --flag', line: 1 }] };
      // Raw quote, raw newlines, and a backslash directly before a raw newline
      const corrupted = JSON.stringify(expected).replace('5\\"', '5"').replace(/\\\\\\n/, '\\\n').replace(/\\n/g, '\n');
      expect(corrupted).toContain('5" panel\nrun:\ncmd \\\n  --flag');
      const result = extractJSON(corrupted, 'test');
      expect(result.success).toBe(true);
      expect(result.data).toEqual(expected);
    });

    it('should not double-escape already escaped quotes', () => {
      const json = '{"suggestions": [{"description": "keep \\"this\\" but fix "that" one"}]}';
      const result = extractJSON(json, 'test');
      expect(result.success).toBe(true);
      expect(result.data.suggestions[0].description).toBe('keep "this" but fix "that" one');
    });

    describe('quoted text that looks like JSON fields (issue #691)', () => {
      const wrap = (description) => `{"suggestions":[{"file":"a.js","line":3,"title":"Crash","description":"${description}"}]}`;

      it.each([
        ['a setting named like a field of the finding', wrap('The loader reads "codes", "file": "codes.json", but an unknown code crashes.')],
        ['any other setting', wrap('The loader accepts "percent", "kind": "fixed", but an unknown code crashes.')],
        ['several settings', wrap('It accepts "percent", "kind": "fixed", "unit": "cm", but not "mm".')],
        ['a setting at the end of the sentence', wrap('The loader accepts "percent", "kind": "fixed".')],
        ['a setting in a code span', wrap('Set `"codes", "file": "codes.json"` in the config.')],
        ['a setting after an equals sign', wrap('Set mode="codes", "file": "codes.json" in the config.')],
        ['a setting in single quotes', wrap(`Set '"codes", "file": "codes.json"' in the config.`)],
        ['a setting in bold', wrap('Set **"codes", "file": "codes.json"** in the config.')],
        ['a setting after a name that starts with a dot', wrap('The loader reads ".env", "file": "codes.json", but an unknown code crashes.')],
        ['a setting with an empty value', wrap('The loader reads "codes", "file": "", but an unknown code crashes.')],
        ['a setting after an unpaired quote', wrap('a 6" pipe reads "codes", "file": "codes.json", but x')],
        ['a setting with one quote already escaped', wrap('reads \\"codes", "file": "codes.json", but unknown')],
        ['a list split across array elements', '{"reasoning": ["accepts "cm", "mm" and "in" only", "next"]}'],
        ['arguments split across array elements', '{"reasoning": ["The missing `.replace("-", "")` is a bug", "next"]}'],
      ])('should treat the response as unreadable for %s', (_, json) => {
        expect(extractJSON(json, 'test').success).toBe(false);
      });

      it.each([
        ['an unpaired quote next to a field with paired ones',
          '{"title": "a 6" pipe", "description": "rename "foo" to bar"}',
          { title: 'a 6" pipe', description: 'rename "foo" to bar' }],
        ['a quote that is never closed before a field with paired ones',
          '{"title": "rename "foo now", "description": "call "bar" here"}',
          { title: 'rename "foo now', description: 'call "bar" here' }],
        ['unpaired quotes in different findings',
          '{"suggestions": [{"title": "a 6" pipe"}, {"title": "a 5" nail"}]}',
          { suggestions: [{ title: 'a 6" pipe' }, { title: 'a 5" nail' }] }],
        ['unpaired quotes in two fields',
          '{"title": "a 6" pipe", "description": "the 6" pipe leaks"}',
          { title: 'a 6" pipe', description: 'the 6" pipe leaks' }],
        ['two fields that each have one quote of a pair already escaped',
          '{"title": "rename \\"foo" now", "description": "call \\"bar" here"}',
          { title: 'rename "foo" now', description: 'call "bar" here' }],
        ['a quoted bracket before a field with a quoted attribute',
          '{"title": "Output must start with "{", not text", "description": "The type="button" attribute is missing"}',
          { title: 'Output must start with "{", not text', description: 'The type="button" attribute is missing' }],
        ['a quoted equals sign before a field with an unpaired quote',
          '{"title": "split(\\"=\\", 2) drops the rest", "description": "the 6" pipe leaks"}',
          { title: 'split("=", 2) drops the rest', description: 'the 6" pipe leaks' }],
        ['unpaired quotes in an array',
          '{"reasoning": ["a 6" pipe", "a 5" nail"]}',
          { reasoning: ['a 6" pipe', 'a 5" nail'] }],
        ['unpaired quotes in a field and in a nested array',
          '{"description": "a 6" pipe", "reasoning": ["a 5" nail"]}',
          { description: 'a 6" pipe', reasoning: ['a 5" nail'] }],
      ])('should still repair %s', (_, json, expected) => {
        expect(extractJSON(json, 'test').data).toEqual(expected);
      });
    });

    it('should still fail on prose that is not JSON', () => {
      const response = 'I reviewed the code and "everything" looks fine, see {"the" "notes" below} for "details".';
      const result = extractJSON(response, 'test');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Failed to extract JSON from response');
    });
  });

  describe('repairUnescapedQuotes', () => {
    it('should return already-valid JSON byte-identical with no repairs', () => {
      const input = '{ "a": "x \\"q\\" y",\n  "b": [1, 2, {"c": "d"}] }';
      const result = repairUnescapedQuotes(input);
      expect(result.text).toBe(input);
      expect(result.repairs).toBe(0);
      expect(result.data).toEqual(JSON.parse(input));
    });

    it('should not judge text that needed no quote repair', () => {
      // Its quotes face like a split sentence, but nothing was guessed
      const input = JSON.stringify({ a: 'reads "codes', b: 'codes.json", but' });
      expect(repairUnescapedQuotes(input).data).toEqual(JSON.parse(input));
    });

    it('should escape each unescaped inner quote', () => {
      const result = repairUnescapedQuotes('{"d": "say "hi" there", "x": 1}');
      expect(result.text).toBe('{"d": "say \\"hi\\" there", "x": 1}');
      expect(result.repairs).toBe(2);
      expect(result.data).toEqual({ d: 'say "hi" there', x: 1 });
    });

    it('should not merge values separated by a missing comma', () => {
      const result = repairUnescapedQuotes('{"a": "x" "b": 1}');
      expect(result.data).toBeNull();
      expect(result.repairs).toBe(0);
    });

    it('should stop within the iteration bound', () => {
      // Every word is quoted, so each repair exposes another bad quote
      const words = Array.from({ length: 30 }, (_, i) => `"w${i}" and`).join(' ');
      const input = `{"d": "start ${words} end"}`;
      const result = repairUnescapedQuotes(input, 5);
      expect(result.data).toBeNull();
      expect(result.repairs).toBe(5);
    });

    it('should give up on errors it does not recognise', () => {
      const result = repairUnescapedQuotes('{"d": "unterminated');
      expect(result.data).toBeNull();
      expect(result.repairs).toBe(0);
    });
  });

  describe('level parameter for logging', () => {
    it('should accept numeric level', () => {
      const result = extractJSON('{"ok": true}', 1);
      expect(result.success).toBe(true);
    });

    it('should accept string level', () => {
      const result = extractJSON('{"ok": true}', 'orchestration');
      expect(result.success).toBe(true);
    });

    it('should use default level when not provided', () => {
      const result = extractJSON('{"ok": true}');
      expect(result.success).toBe(true);
    });
  });
});
