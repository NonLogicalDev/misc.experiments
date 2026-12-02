<script lang="ts">
  import {
    filterFields,
    filterKind,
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

{#if filterOpen || filterRules.length > 0}
  <section class="filter-builder">
    <div class="filter-builder-head">
      <div>
        <span>Where</span>
        <strong>{filterRules.length === 0 ? "No rules" : `${filterRules.length} ${filterRules.length === 1 ? "rule" : "rules"}`}</strong>
      </div>
      <button class="secondary-button" type="button" onclick={addFilterRule}>+ Add filter rule</button>
    </div>

    {#if filterRules.length === 0}
      <p class="filter-empty">Add a rule to filter by name, tag, date, URL, domain, path, size, or page count.</p>
    {:else}
      <div class="filter-rules">
        {#each filterRules as rule}
          <div class="filter-rule">
            <span class="filter-join">And</span>
            <select value={rule.field} onchange={(event) => updateFilterRule(rule.id, { field: selectValue(event) as FilterField })}>
              {#each filterFields as field}
                <option value={field.value}>{field.label}</option>
              {/each}
            </select>
            <select value={rule.operator} onchange={(event) => updateFilterRule(rule.id, { operator: selectValue(event) })}>
              {#each operatorsForField(rule.field) as operator}
                <option value={operator[0]}>{operator[1]}</option>
              {/each}
            </select>

            {#if ruleNeedsValue(rule)}
              {#if filterKind(rule.field) === "tag"}
                <select value={rule.value} onchange={(event) => updateFilterRule(rule.id, { value: selectValue(event) })}>
                  <option value="">Select tag</option>
                  {#each tags as tag}
                    <option value={tag.id}>{tag.name}</option>
                  {/each}
                </select>
              {:else if filterKind(rule.field) === "date"}
                <input type="date" value={rule.value} onchange={(event) => updateFilterRule(rule.id, { value: inputValue(event) })} />
                {#if ruleNeedsSecondValue(rule)}
                  <input type="date" value={rule.value2} onchange={(event) => updateFilterRule(rule.id, { value2: inputValue(event) })} />
                {/if}
              {:else if filterKind(rule.field) === "number"}
                <input type="number" min="0" step={rule.field === "size_mb" ? "0.1" : "1"} value={rule.value} placeholder="Value" oninput={(event) => updateFilterRule(rule.id, { value: inputValue(event) })} />
                {#if ruleNeedsSecondValue(rule)}
                  <input type="number" min="0" step={rule.field === "size_mb" ? "0.1" : "1"} value={rule.value2} placeholder="Value" oninput={(event) => updateFilterRule(rule.id, { value2: inputValue(event) })} />
                {/if}
              {:else}
                <input type="text" value={rule.value} placeholder={rule.operator === "regex" ? "Regular expression" : "Value"} oninput={(event) => updateFilterRule(rule.id, { value: inputValue(event) })} />
              {/if}
            {/if}

            <button class="icon-button danger" type="button" title="Delete filter" onclick={() => removeFilterRule(rule.id)}>x</button>
          </div>
        {/each}
      </div>
    {/if}
  </section>
{/if}
