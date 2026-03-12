# Playwright Auto-Healer - Comprehensive Diagnostic

> Version analyzed: `1.0.4`
> Date: 2026-03-11
> Source files: 10 TypeScript files, ~930 LOC (excluding tests - there are none)

---

## 1. ARCHITECTURAL ANALYSIS

### Overall Design

The library follows a layered architecture with five distinct layers:

```
CLI (cli.ts)
  -> Fixtures (playwright-fixtures.ts)
    -> Setup (setup.ts)
      -> Instrumentation (instrument.ts)
        -> Healer (healer.ts)
          -> AIProvider (ai-provider.ts)
          -> DOMManager (dom-manager.ts)
```

Additionally, a parallel integration path exists via:

```
PlaywrightHealer wrapper (playwright-wrapper.ts)
  -> AutoHealer (healer.ts)
    -> AIProvider / DOMManager
```

### Separation of Concerns

**What works:**
- `AIProvider` is cleanly separated from the healing logic.
- `DOMManager` handles DOM persistence independently.
- `types.ts` centralizes shared interfaces.

**What doesn't work:**
- **Duplicated config resolution**: The exact same environment variable reading logic (`AI_PROVIDER`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OLLAMA_MODEL`, etc.) is duplicated verbatim in `setup.ts`, `healer.ts` (AutoHealer constructor), and `cli.ts`. There is no single source of truth for configuration.
- **Two parallel healing pipelines**: `instrument.ts` (monkey-patching `page.locator`) and `playwright-wrapper.ts` (wrapper class) implement the same try-catch-heal-retry logic independently with different semantics, different caching strategies, and different result tracking. This is a maintenance trap.
- **`HealingResult` is defined twice**: Once in `types.ts` (exported) and once as a local interface in `instrument.ts` with different fields (`selectorType`, `file`, `line`). The exported `HealingResult` type is not the one actually used in the core pipeline.
- **The `instrument.ts` module is doing too much**: Caller info extraction, selector type detection, selector value extraction (unused), healing result persistence, locator monkey-patching, and cache management are all in one 201-line file with no abstraction boundaries.

### Design Patterns Used

| Pattern | Where | Assessment |
|---------|-------|------------|
| Strategy (AI providers) | `AIProvider` class | Incomplete - uses if/else branching instead of true strategy pattern. Adding a new provider requires modifying the class. |
| Monkey-patching | `instrument.ts` | Fragile. Only patches `click` and `fill`, missing many Playwright actions. |
| Wrapper | `playwright-wrapper.ts` | Cleaner but also only covers `click`, `fill`, `type`, `waitFor`. |
| In-memory cache | `healer.ts`, `instrument.ts` | Both implement their own caches independently. |
| Singleton-like globals | `instrument.ts` `globalHealingCache` | Module-level mutable state; problematic for parallel test execution. |

### Design Patterns Missing

- **Factory**: No factory for creating AI providers. Constructor takes all possible parameters for all providers.
- **Observer/Event Emitter**: No event system for healing lifecycle (before-heal, after-heal, on-failure). Would enable pluggable reporting.
- **Plugin/Adapter**: No interface for LLM providers. Cannot add providers without modifying `AIProvider`.
- **Configuration Object Builder**: Config is scattered across env vars, constructor params, and hardcoded defaults in three different files.

### Scalability

The current design does not scale for:
- Adding new LLM providers (requires modifying `AIProvider` class internals)
- Adding new Playwright actions to heal (requires modifying both `instrument.ts` and `playwright-wrapper.ts`)
- Parallel test execution (module-level `globalHealingCache` is shared across all tests in a worker)
- Multi-page scenarios (instrumentation is per-page with no coordination)

---

## 2. LLM INTEGRATION EFFICIENCY

### Communication Model

Single synchronous request-response per broken selector. No batching, no streaming, no queuing.

### Payload Analysis

**What is sent to the LLM:**

```
Prompt = static instructions (~400 chars)
       + broken selector (~20-100 chars)
       + current DOM body (up to 8,000 chars)
       + optional historical DOM body (up to 8,000 chars)
```

**Worst case per call**: ~16,500 characters (~4,100 tokens for GPT-class models, slightly different for Gemini/Claude tokenizers).

**Problems:**

1. **Entire body is sent**: `page.content()` returns the full serialized DOM including `<script>`, `<style>`, SVGs, inline data URIs, etc. The `truncateDOM` method extracts `<body>` content and truncates at 8,000 chars, but this is a naive substring cut that can break mid-tag, producing malformed HTML that confuses the LLM.

2. **No DOM reduction**: There is no attempt to:
   - Remove `<script>` and `<style>` tags
   - Remove hidden elements
   - Strip data attributes irrelevant to the selector
   - Focus on the region of the page most likely to contain the target element
   - Compress whitespace or remove comments

3. **Historical DOM doubles the payload**: When available, the full historical DOM is appended, doubling token cost with questionable value since the LLM has no way to diff them effectively.

4. **No structured output format**: The LLM is asked to return "only the selector" but there's no JSON schema, no function calling, no structured output mode. The response is cleaned by stripping markdown code fences, which is brittle.

### Token Usage Efficiency: **Poor**

A well-optimized version could reduce token usage by 60-80% by:
- Stripping scripts, styles, comments, hidden elements
- Using a minimal DOM representation (tag + relevant attributes only)
- Scoping to the subtree most likely to contain the target element
- Removing historical DOM (low value-to-cost ratio)
- Using structured output (JSON mode / function calling)

### Prompt Design Quality: **Functional but basic**

The prompt (`ai-provider.ts:140-164`) is:
- Clear in intent
- Provides examples (good)
- Specifies a priority order for selector types (good)

But:
- Lacks a system message / role definition
- Doesn't tell the LLM the context (testing framework, why the selector broke)
- Doesn't provide negative examples (what NOT to return)
- Doesn't use structured output / JSON mode
- The "prefer placeholder > data-test > data-testid > id > name" priority is opinionated and may not match the user's actual selector strategy

---

## 3. PLAYWRIGHT INTEGRATION

### Integration Depth

The library interacts with Playwright through two mechanisms:

1. **`page.content()`** - Used to get DOM. This is a stable public API. Correct usage.
2. **`page.locator(selector)`** - Used both normally and via monkey-patching. This is the core public API. Mostly correct.

### Monkey-Patching Risk (`instrument.ts`)

```typescript
page.locator = function(selector: string, options?: any) { ... }
```

This replaces `page.locator` with a custom implementation that wraps the original. **Critical issues:**

- **Incomplete coverage**: Only `click` and `fill` are patched. Playwright's `Locator` has 40+ methods (`check`, `uncheck`, `selectOption`, `press`, `hover`, `dblclick`, `textContent`, `inputValue`, `isVisible`, `waitFor`, etc.). Any action not patched will fail without healing.
- **Proxy chain breakage**: The patched `locator.click` creates a new locator via `page.locator(result.newSelector!)` for retry, which goes through the patch again, creating potential infinite recursion if the healed selector also fails.
- **TypeScript types lost**: The `PlaywrightPage` and `PlaywrightLocator` are typed as `any`, so consumers lose all type safety.
- **Options passthrough**: The patched `click` spreads `{ ...clickOptions, timeout: 5000 }`, which overrides the user's timeout. If a user passes `{ timeout: 30000 }`, it becomes `{ timeout: 5000 }`.

### Compatibility Risks

- **`page.type()` is deprecated** in Playwright in favor of `locator.pressSequentially()`. The wrapper exposes `type()`.
- **Minimum version `>=1.40.0`** as peer dependency is reasonable, but no maximum version is specified. Breaking changes in Playwright's locator chain could break the monkey-patching silently.
- **No use of `page.getByRole()`, `page.getByText()`, etc.**: The library operates entirely in CSS/attribute selector space. Modern Playwright best practices recommend role-based and text-based locators, which this library cannot heal to.

### Auto-Waiting

Playwright's built-in auto-waiting is partially preserved:
- The original `locator.click()` call respects auto-waiting (good).
- The healing validation uses `locator.first().waitFor({ timeout: 2000 })` which is correct but the 2-second timeout is hardcoded and short.
- The retry after healing creates a fresh locator and calls the action, which does trigger auto-waiting again (correct).

---

## 4. DEVELOPER EXPERIENCE (DX)

### Setup Complexity

**Good:**
- npm install + `.env` file + one import change = working.
- CLI mode (`npx playwright-auto-healer scan "npx playwright test"`) is genuinely simple.
- Multiple integration methods (CLI, setup function, wrapper class, manual) give flexibility.

**Bad:**
- The CLI hardcodes `GEMINI_API_KEY` check (`cli.ts:200-204`) even when using Ollama or Anthropic. Running `npx playwright-auto-healer scan` with `AI_PROVIDER=ollama` will exit with "Error: GEMINI_API_KEY not found in environment". This is a blocking bug.
- `.env.example` only documents Gemini, not Ollama or Anthropic.
- No `init` command to scaffold configuration.

### API Surface

Five different integration methods for the same feature is confusing. The README documents them well, but a new user must understand the tradeoffs between:
1. CLI + import replacement
2. `setupAutoHealing(page)` 
3. `AutoHealer` class (manual)
4. `PlaywrightHealer` / `withAutoHealing` wrapper
5. `getHealingResults()` (read-only)

Methods 1-2 and Method 4 do the same thing differently. This should be two methods at most: automatic (instrument) and manual (class).

### Debugging & Observability

**Good:**
- Prompts are saved to `.playwright-healer/temp/last-prompt.txt` (Ollama/Anthropic only, not Gemini).
- Healing results are persisted to JSON.
- Console logging throughout the pipeline.

**Bad:**
- Console logging is excessive and unstructured (`console.log` everywhere). No log levels, no way to silence or filter.
- **API key is logged to console** (`ai-provider.ts:27`): `console.log(\`Anthropic API Key (first 20 chars): ${apiKey.substring(0, 20)}...\`)`. This is a security issue.
- No structured events or hooks for programmatic observability.
- No way to enable/disable debug logging.

### Documentation

The README is well-structured with clear examples for each integration method, flow diagrams, and configuration reference. It is above average for a v1 library. However:
- The flow diagram is duplicated in the README.
- No API reference docs (JSDoc is minimal).
- No troubleshooting guide.
- No CI/CD integration examples despite being listed as a use case.

---

## 5. RELIABILITY & DETERMINISM

### Predictability of Self-Healing

**Low determinism.** The healing outcome depends on:
1. The LLM model used (different models produce different selectors)
2. The DOM state at the moment of failure (race conditions possible)
3. The 8,000-char truncation boundary (different pages produce different truncations)
4. Whether historical DOM exists (first run vs subsequent runs)
5. LLM temperature/sampling (not controlled - defaults vary by provider)

There is no way to make healing deterministic or reproducible.

### Failure Modes

| Failure Mode | Handled? | Consequence |
|---|---|---|
| LLM returns invalid selector | Partially | Tries the selector, catches failure, but caches the failure permanently for the session |
| LLM returns multiple selectors | No | First result used, may be wrong |
| LLM returns explanation text instead of selector | Partially | Code fence stripping helps, but prose responses will be tried as selectors |
| LLM API timeout | Yes | Error propagated, original error re-thrown |
| LLM API rate limit | Gemini only | Quota error detected; Anthropic/Ollama don't handle rate limits |
| DOM changes between capture and retry | No | Healed selector validated against stale DOM context |
| Network errors during LLM call | Yes | Generic error handling |
| Multiple elements match healed selector | No | `.first()` is used for validation but the actual retry uses the full locator, which may match multiple elements |

### Silent Failures

- **Failed healings are cached**: If a selector fails to heal, it's cached in `healingCache` (healer.ts:113-114) and `globalHealingCache` (instrument.ts:17). Subsequent attempts for the same selector will immediately return the cached failure without retrying. This is correct for performance but means a transient LLM failure permanently blocks healing for that selector within a test run.
- **`healAndRetry` in `instrument.ts` may silently swallow errors**: Lines 117-132 catch the healed selector error and call `saveHealingResult` with `status: 'failed'`, but then fall through to `throw error` (line 148) with the **original** error, not the healed selector error. The healed selector failure details are lost.

### Test Isolation

**Major concern**: `globalHealingCache` in `instrument.ts` is a module-level `Map`. In Playwright's default configuration, tests in the same worker share the same Node.js process. This means:
- Cache from test A leaks to test B.
- If test A heals `#login-btn` to `#sign-in-btn`, test B will use the cached result without verifying it.
- Different pages may have different DOMs, making cached selectors invalid.

---

## 6. PERFORMANCE

### Impact on Test Execution Time

**Per broken selector (happy path):**
1. DOM capture: `page.content()` ~50-200ms
2. Historical DOM read: file I/O ~5-20ms
3. LLM API call: **1-15 seconds** (Ollama local: 1-5s, Gemini: 2-8s, Anthropic: 2-10s)
4. Selector validation: `waitFor({ timeout: 2000 })` up to 2s
5. Action retry: ~100-500ms

**Total per healed selector: 3-20 seconds.**

For a test suite with 5 broken selectors, healing adds **15-100 seconds** to execution time. This is significant.

### LLM Call Frequency

One LLM call per broken selector per test run (after cache). No batching - if 10 selectors break, 10 sequential LLM calls are made.

### Batching Strategy

**None.** Each broken selector triggers an independent LLM call. Potential optimization: batch all failures in a page and send one LLM call with all broken selectors + one DOM snapshot.

### Caching

Two independent caches exist:
- `healingCache` in `AutoHealer` (instance-scoped, Map)
- `globalHealingCache` in `instrument.ts` (module-scoped, Map)

Both are in-memory only, not persisted across runs. The historical DOM files provide a form of cross-run learning, but the actual selector mappings are not cached across runs.

### Cost Per Test Run

Assuming Gemini Flash pricing (~$0.075/1M input tokens, ~$0.30/1M output tokens):
- Average prompt: ~3,000 tokens input, ~20 tokens output
- Per healing: ~$0.000225 input + $0.000006 output = **~$0.00023**
- 10 healings per run: **~$0.0023 per run**
- 1000 runs/month: **~$2.30/month**

For Anthropic Haiku: approximately the same order of magnitude.

Cost is not a concern at typical test suite scale. **Latency is the real problem.**

---

## 7. SECURITY & PRIVACY

### Data Sent to LLM Providers

Every healing call sends:
1. **Full page body HTML** (up to 8,000 chars) - may contain:
   - User data visible on the page
   - Internal URLs and API endpoints
   - Application structure and component names
   - Potentially PII if the page displays user information
   - Session tokens in hidden form fields
   - CSRF tokens

2. **The broken CSS selector** - reveals test infrastructure naming conventions.

3. **Historical DOM snapshots** are stored on disk in `.playwright-healer/logs/`. If the project directory is compromised, these contain historical page content.

### Critical Security Issues

1. **API key logged to console** (`ai-provider.ts:27`):
   ```typescript
   console.log(`Anthropic API Key (first 20 chars): ${apiKey.substring(0, 20)}...`);
   ```
   This logs the first 20 characters of the API key to stdout. In CI/CD environments, this will appear in build logs. For Anthropic keys (prefix `sk-ant-api03-`), 20 chars reveals the entire prefix and part of the secret.

2. **`.env` file contains a real API key** in the repository (`.env` has `GEMINI_API_KEY=AIzaSy...`). While `.env` is in `.gitignore`, the `.env.example` pattern suggests developers might copy it. The actual `.env` should never be in the repo.

3. **No data sanitization before sending to LLM**: No option to strip sensitive content, mask PII, or exclude certain DOM regions from the payload.

4. **Prompt files written to disk** (`last-prompt.txt`) contain the full DOM sent to the LLM. These persist in `.playwright-healer/temp/` until the next run.

5. **No TLS/certificate verification configuration** for Ollama connections. The default `http://localhost:11434` is unencrypted, which is fine for local, but if pointed to a remote Ollama server, data is sent in plaintext.

---

## 8. EXTENSIBILITY & ROADMAP READINESS

### Adding New Healing Strategies

**Difficulty: High.** The healing strategy is hardcoded:
1. Capture entire DOM
2. Send to LLM with fixed prompt
3. Try returned selector

To add strategies like "try common selector transformations first" (e.g., `#old-id` -> try `[data-testid="old-id"]`), "use visual element matching", or "use accessibility tree", you'd need to modify `healer.ts` and `ai-provider.ts` directly. No strategy interface exists.

### LLM Provider Pluggability

**Difficulty: Medium-High.** The `AIProvider` class uses if/else branching:

```typescript
if (this.provider === 'ollama') {
  return this.suggestWithOllama(prompt);
} else if (this.provider === 'anthropic') {
  return this.suggestWithAnthropic(prompt);
} else {
  return this.suggestWithGemini(prompt);
}
```

Adding OpenAI would require:
1. Adding to the union type in `types.ts`
2. Adding constructor logic in `AIProvider`
3. Adding a `suggestWithOpenAI` method
4. Adding config/env var handling in `setup.ts`, `healer.ts`, and `cli.ts`

A provider interface + factory would reduce this to implementing one class and registering it.

### Agent-Tools Architecture Readiness

**Not ready.** The current architecture is a simple request-response loop. Moving toward an agent model (where the LLM can request tools like "query the accessibility tree", "try this selector", "get element screenshot", "check element visibility") would require:

- An execution loop / agent runtime
- A tool registry with Playwright-backed tools
- Structured message passing (function calling / tool use)
- State management for multi-turn conversations
- Token budget management

None of these abstractions exist. The refactoring would be substantial but the current module boundaries (AIProvider, DOMManager, Healer) provide reasonable starting points.

### Missing Abstractions

1. **`LLMProvider` interface** - For pluggable providers
2. **`HealingStrategy` interface** - For pluggable healing approaches (LLM, heuristic, visual, etc.)
3. **`DOMExtractor` interface** - For different DOM reduction strategies
4. **`EventBus` / `HealingLifecycle`** - For hooks and reporting
5. **`SelectorMapper`** - For persisting selector-to-selector mappings across runs
6. **`ConfigManager`** - Single source of truth for configuration

---

## 9. CRITICAL ISSUES

| # | Issue | Classification | Severity |
|---|-------|----------------|----------|
| 1 | **CLI blocks non-Gemini providers**: `cli.ts:200-204` checks for `GEMINI_API_KEY` and exits regardless of `AI_PROVIDER` setting. Ollama and Anthropic users cannot use the CLI. | reliability | **critical** |
| 2 | **API key logged to stdout**: `ai-provider.ts:27` logs first 20 chars of Anthropic API key. Will appear in CI logs. | security | **critical** |
| 3 | **Incomplete action coverage**: Only `click` and `fill` are healed in `instrument.ts`. `check`, `selectOption`, `press`, `hover`, `textContent`, `inputValue`, `isVisible`, and 30+ other Locator methods will fail without healing. | reliability | **high** |
| 4 | **Duplicated and divergent healing pipelines**: `instrument.ts` and `playwright-wrapper.ts` implement the same logic independently with different behaviors, caches, and result tracking. Bug fixes must be applied twice. | architectural | **high** |
| 5 | **Full unsanitized DOM sent to LLM**: No script/style stripping, no PII masking, no scope reduction. Wastes tokens and risks data leakage. | security / performance | **high** |

---

## 10. STRATEGIC RECOMMENDATIONS

### Quick Wins (hours)

1. **Fix CLI provider check** (`cli.ts:200-204`): Replace the `GEMINI_API_KEY` hardcheck with provider-aware validation that reads `AI_PROVIDER` and checks the corresponding key.

2. **Remove API key logging** (`ai-provider.ts:27`): Delete `console.log(\`Anthropic API Key (first 20 chars): ...\`)`. Replace with `console.log('Anthropic provider initialized')` at most.

3. **Strip `<script>` and `<style>` from DOM** before sending to LLM: Add a simple regex or DOM parser step in `truncateDOM()`:
   ```typescript
   content = content.replace(/<script[\s\S]*?<\/script>/gi, '');
   content = content.replace(/<style[\s\S]*?<\/style>/gi, '');
   content = content.replace(/<!--[\s\S]*?-->/g, '');
   ```
   This alone could reduce token usage by 30-60%.

4. **Update `.env.example`** to document all three providers (Ollama, Gemini, Anthropic) with the same format as the README.

5. **Extract config resolution** into a single `resolveConfig()` function to eliminate the triple duplication across `setup.ts`, `healer.ts`, and `cli.ts`.

### Medium-Term Improvements (days)

1. **Unify healing pipelines**: Deprecate `PlaywrightHealer` wrapper. Keep `instrument.ts` (monkey-patching) as the single automatic path and `AutoHealer` as the manual path. Or better: build one core `HealingEngine` and have both paths delegate to it.

2. **Expand action coverage in `instrument.ts`**: Implement a generic Proxy-based approach instead of patching individual methods:
   ```typescript
   const handler = {
     get(target, prop) {
       if (typeof target[prop] === 'function' && isActionMethod(prop)) {
         return async (...args) => {
           try { return await target[prop](...args); }
           catch (e) { /* heal and retry */ }
         };
       }
       return target[prop];
     }
   };
   return new Proxy(locator, handler);
   ```

3. **Introduce `LLMProvider` interface**:
   ```typescript
   interface LLMProvider {
     name: string;
     suggestSelector(prompt: string): Promise<string>;
   }
   ```
   Implement `GeminiProvider`, `AnthropicProvider`, `OllamaProvider` as separate classes. Use a factory/registry pattern.

4. **Add structured logging**: Replace `console.log` with a simple leveled logger (`debug`, `info`, `warn`, `error`) with a configurable verbosity level (e.g., `HEALER_LOG_LEVEL=debug`).

5. **Persist selector mappings across runs**: Save successful `original -> healed` mappings to a JSON file. On subsequent runs, check the mapping file first before calling the LLM. This would make repeated runs near-instant for already-healed selectors.

6. **Add a test suite**: There are zero tests. At minimum, add:
   - Unit tests for `AIProvider` prompt building and response parsing
   - Unit tests for `DOMManager` file operations
   - Unit tests for `detectSelectorType` and `getCallerInfo`
   - Integration tests with a mocked LLM provider
   - An end-to-end test with a simple HTML page and a broken selector

### Long-Term Architectural Evolution

1. **Agent-tools architecture**: Replace the single-shot prompt-response with an agent loop:
   - The LLM is given tools: `query_accessibility_tree`, `try_selector`, `get_element_screenshot`, `get_computed_styles`, `list_similar_elements`
   - The agent iterates: tries a selector, observes the result, refines
   - This dramatically improves healing accuracy for complex cases
   - Requires: function calling support per provider, agent runtime loop, tool registry

2. **DOM intelligence layer**: Instead of sending raw HTML:
   - Build a lightweight DOM representation (tag, id, classes, data-*, role, aria-*, text content)
   - Compute similarity scores between the broken selector's expected element and current DOM elements
   - Send only the top-N candidate elements to the LLM, not the whole page
   - This reduces tokens by 90%+ and improves accuracy

3. **Selector stability scoring**: Track which selectors break frequently across runs. Generate a "stability report" that proactively recommends replacing fragile selectors before they break, rather than healing them after.

4. **Visual regression integration**: When a selector breaks, capture a screenshot and use vision models (GPT-4V, Claude Vision, Gemini Vision) to identify the target element visually. This handles cases where the DOM structure changed completely but the visual appearance is the same.

5. **Playwright Test Reporter plugin**: Instead of (or in addition to) monkey-patching, implement a proper Playwright Reporter that hooks into the test lifecycle. This is cleaner, less fragile, and supported by Playwright's API contract.

6. **Cross-run learning database**: Replace file-based DOM snapshots with a lightweight SQLite or JSON database that stores:
   - Selector mappings with confidence scores
   - DOM fingerprints for change detection
   - Healing success rates per selector pattern
   - Average healing latency per provider

---

## Appendix: File-by-File Summary

| File | LOC | Responsibility | Issues |
|------|-----|---------------|--------|
| `index.ts` | 17 | Public API exports | `try/catch` around `require` for optional dep is fine but `let test: any` loses types |
| `types.ts` | 18 | Shared types | Incomplete - `HealingResult` in `instrument.ts` has more fields |
| `ai-provider.ts` | 172 | LLM communication | API key logging, no provider interface, naive DOM truncation |
| `healer.ts` | 126 | Core healing orchestration | Duplicates config resolution, good caching, `any` types |
| `dom-manager.ts` | 46 | DOM persistence | Clean. Filename collision possible for long/similar selectors |
| `playwright-wrapper.ts` | 112 | OOP wrapper API | Parallel pipeline to instrument.ts, limited action coverage |
| `playwright-fixtures.ts` | 32 | Test fixture extension | Clean. Conditional on env var. |
| `instrument.ts` | 201 | Monkey-patching core | Most complex file. Module-global cache, only click/fill patched |
| `setup.ts` | 63 | Setup entry point | Config duplication, clean API |
| `cli.ts` | 222 | CLI entry point | Gemini-only gate bug, hardcoded 2s report delay |

---

## Appendix: Dependency Analysis

| Dependency | Version | Purpose | Risk |
|------------|---------|---------|------|
| `@anthropic-ai/sdk` | ^0.68.0 | Anthropic Claude API | Low - official SDK |
| `@google/generative-ai` | ^0.2.1 | Google Gemini API | **Medium** - very old version (current is 0.21+). May lack features/fixes. |
| `@octokit/rest` | ^20.0.0 | GitHub PR creation | **Unused** - listed as dependency but never imported. Dead weight. |
| `dotenv` | ^16.6.1 | Env var loading | Low |
| `ollama` | ^0.6.2 | Ollama local LLM | Low - official SDK |

**`@octokit/rest` should be removed.** It adds ~2MB to the package for a feature that doesn't exist yet.

**`@google/generative-ai` at `^0.2.1` is severely outdated.** The current version is 0.21+. The model names used (`models/gemini-1.5-flash`, etc.) may not work with this SDK version, or the API surface may differ.
