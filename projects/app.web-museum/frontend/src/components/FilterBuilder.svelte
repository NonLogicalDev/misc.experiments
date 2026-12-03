<script lang="ts">
  import { Plus, X } from "@lucide/svelte";
  import {
    filterFields,
    filterKind,
    isFilterRuleActive,
    operatorsForField,
    ruleNeedsSecondValue,
    ruleNeedsValue,
    type FilterField,
    type FilterRule
  } from "../lib/model";
  import type { TagRecord } from "../lib/types";

  let {
    filterOpen = $bindable(false),
    filterRules,
    tags,
    addFilterRule,
    removeFilterRule,
    updateFilterRule
  }: {
    filterOpen: boolean;
    filterRules: FilterRule[];
    tags: TagRecord[];
    addFilterRule: () => void;
    removeFilterRule: (id: string) => void;
    updateFilterRule: (id: string, patch: Partial<FilterRule>) => void;
  } = $props();

  function inputValue(event: Event) {
    return (event.currentTarget as HTMLInputElement).value;
  }

  function selectValue(event: Event) {
    return (event.currentTarget as HTMLSelectElement).value;
  }
</script>

{#if filterOpen}
  <section class="filters" aria-labelledby="filters-heading">
    <div class="filters-head">
      <div class="filters-title">
        <h2 id="filters-heading">Filters</h2>
        <span>{filterRules.length === 0 ? "Show everything" : `${filterRules.filter(isFilterRuleActive).length} active · Match all`}</span>
      </div>
      <div class="filters-actions">
        <button class="add-rule" type="button" onclick={addFilterRule}><Plus size={15} aria-hidden="true" /> Add rule</button>
        <button class="close-filters" type="button" aria-label="Close filters" onclick={() => (filterOpen = false)}><X size={17} aria-hidden="true" /></button>
      </div>
    </div>

    {#if filterRules.length > 0}
      <div class="rules">
        {#each filterRules as rule, index (rule.id)}
          <div class="rule">
            <span class="conjunction">{index === 0 ? "Where" : "And"}</span>
            <select aria-label="Filter field" value={rule.field} onchange={(event) => updateFilterRule(rule.id, { field: selectValue(event) as FilterField })}>
              {#each filterFields as field}
                <option value={field.value}>{field.label}</option>
              {/each}
            </select>
            <select aria-label="Filter operator" value={rule.operator} onchange={(event) => updateFilterRule(rule.id, { operator: selectValue(event) })}>
              {#each operatorsForField(rule.field) as operator}
                <option value={operator[0]}>{operator[1]}</option>
              {/each}
            </select>

            {#if ruleNeedsValue(rule)}
              {#if filterKind(rule.field) === "tag"}
                <select class="value" aria-label="Filter tag" value={rule.value} onchange={(event) => updateFilterRule(rule.id, { value: selectValue(event) })}>
                  <option value="">Select tag</option>
                  {#each tags as tag}
                    <option value={tag.id}>{tag.name}</option>
                  {/each}
                </select>
              {:else if filterKind(rule.field) === "date"}
                <input class="value" aria-label="Filter date" type="date" value={rule.value} onchange={(event) => updateFilterRule(rule.id, { value: inputValue(event) })} />
                {#if ruleNeedsSecondValue(rule)}
                  <input class="value" aria-label="Filter end date" type="date" value={rule.value2} onchange={(event) => updateFilterRule(rule.id, { value2: inputValue(event) })} />
                {/if}
              {:else if filterKind(rule.field) === "number"}
                <input class="value" aria-label="Filter value" type="number" min="0" step={rule.field === "size_mb" ? "0.1" : "1"} value={rule.value} placeholder="Value" oninput={(event) => updateFilterRule(rule.id, { value: inputValue(event) })} />
                {#if ruleNeedsSecondValue(rule)}
                  <input class="value" aria-label="Filter end value" type="number" min="0" step={rule.field === "size_mb" ? "0.1" : "1"} value={rule.value2} placeholder="To" oninput={(event) => updateFilterRule(rule.id, { value2: inputValue(event) })} />
                {/if}
              {:else}
                <input class="value" aria-label="Filter value" type="text" value={rule.value} placeholder={rule.operator === "regex" ? "Regular expression" : "Value"} oninput={(event) => updateFilterRule(rule.id, { value: inputValue(event) })} />
              {/if}
            {/if}
            <button class="remove-rule" type="button" aria-label={`Remove filter rule ${index + 1}`} title="Remove filter rule" onclick={() => removeFilterRule(rule.id)}><X size={17} aria-hidden="true" /></button>
          </div>
        {/each}
      </div>
      <p class="hint">Changes apply as you edit.</p>
    {/if}
  </section>
{/if}

<style>
  .filters { margin: 12px 0 16px; padding: 14px; border: 1px solid var(--museum-line); border-radius: 10px; background: var(--museum-surface); color: var(--museum-text); }
  .filters-head, .filters-actions, .filters-title { display: flex; align-items: center; }
  .filters-head { justify-content: space-between; gap: 12px; }
  .filters-title { gap: 10px; min-width: 0; }
  .filters-title h2 { margin: 0; font: inherit; font-weight: 700; }
  .filters-title span, .hint, .conjunction { color: var(--museum-muted); font-size: .78rem; }
  .filters-actions { gap: 6px; flex-shrink: 0; }
  .filters button { min-height: 34px; border-radius: 6px; cursor: pointer; font: inherit; }
  .add-rule { display:flex; align-items:center; gap:5px; padding: 0 10px; color: var(--museum-text); background: var(--museum-bg); border: 1px solid var(--museum-line); font-size: .83rem !important; font-weight: 650 !important; white-space: nowrap; }
  .close-filters, .remove-rule { display:grid; place-items:center; width: 34px; padding: 0; border: 1px solid transparent; background: transparent; color: var(--museum-muted); line-height: 1; }
  .filters button:hover { color: var(--museum-text); border-color: var(--museum-line); }
  .filters :is(button, input, select):focus-visible { outline: 2px solid var(--museum-accent); outline-offset: 2px; }
  .rules { display: grid; gap: 8px; margin-top: 10px; }
  .rule { display: flex; gap: 6px; align-items: center; }
  .conjunction { min-width: 42px; }
  .rule input, .rule select { min-width: 0; height: 36px; padding: 0 9px; border: 1px solid var(--museum-line); border-radius: 6px; background: var(--museum-bg); color: var(--museum-text); font: inherit; font-size: .85rem; }
  .rule select { max-width: 180px; }
  .rule .value { flex: 1 1 120px; }
  .remove-rule { flex: 0 0 34px; }
  .hint { margin: 8px 0 0; }
  @media (max-width: 600px) {
    .filters { padding: 10px; }
    .filters-title { gap: 6px; flex-wrap: wrap; }
    .rule { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 34px; }
    .conjunction { grid-column: 1 / -1; }
    .rule select { max-width: none; width: 100%; }
    .rule .value { width: 100%; grid-column: span 2; }
    .remove-rule { grid-column: 3; grid-row: 2; }
    .hint { font-size: .75rem; }
  }
</style>
