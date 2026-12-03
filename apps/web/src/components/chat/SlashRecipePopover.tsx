import {
  matchWorkflowRecipes,
  renderWorkflowRecipePrompt,
  type ExecutionMode,
  type WorkflowRecipe,
} from "@rakazo/contracts";
import React, { useEffect, useState } from "react";

export interface SlashRecipePopoverProps {
  query: string;
  recipes: readonly WorkflowRecipe[];
  onApplyRecipe: (params: { prompt: string; recommendedMode: ExecutionMode }) => void;
  onClose: () => void;
}

export function SlashRecipePopover({
  query,
  recipes,
  onApplyRecipe,
  onClose,
}: SlashRecipePopoverProps) {
  const matched = matchWorkflowRecipes(recipes, query);
  const [selectedRecipe, setSelectedRecipe] = useState<WorkflowRecipe | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    setSelectedRecipe(null);
    setValues({});
  }, [query]);

  if (selectedRecipe) {
    return (
      <div
        data-testid="slash-recipe-form"
        className="absolute bottom-full left-0 right-0 z-30 mb-2 rounded-2xl border border-[#2A2A32] bg-[#16161A] p-3.5 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <code className="rounded bg-[#24242B] px-2 py-0.5 text-[12px] font-semibold text-emerald-300">
              {selectedRecipe.slashCommand}
            </code>
            <span className="truncate text-[13px] font-medium text-[#ECECEE]">
              {selectedRecipe.title}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                selectedRecipe.recommendedMode === "plan"
                  ? "bg-amber-500/15 text-amber-300"
                  : "bg-emerald-500/15 text-emerald-300"
              }`}
            >
              {selectedRecipe.recommendedMode === "plan" ? "🛡️ Mode Plan" : "⚡ Mode Act"}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer la recette"
              className="rounded px-1.5 py-0.5 text-[12px] text-[#85858A] hover:bg-[#232329] hover:text-white cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="mt-2.5 space-y-2">
          {selectedRecipe.variables.map((v) => (
            <div key={v.key}>
              <label className="mb-1 block text-[11.5px] font-medium text-[#B8B8BF]">
                {v.label} {v.required ? <span className="text-amber-400">*</span> : null}
              </label>
              <input
                value={values[v.key] ?? v.defaultValue ?? ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [v.key]: e.target.value }))}
                placeholder={v.placeholder ?? ""}
                className="w-full rounded-lg border border-[#2C2C33] bg-[#1D1D22] px-3 py-1.5 text-[13px] text-[#ECECEE] placeholder-[#6C6C73] outline-none focus:border-emerald-500/50"
              />
            </div>
          ))}
        </div>

        <div className="mt-3 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setSelectedRecipe(null)}
            className="rounded-lg border border-[#2B2B31] px-2.5 py-1 text-[12px] text-[#A8A8AD] hover:bg-[#222227] cursor-pointer"
          >
            Retour
          </button>
          <button
            type="button"
            data-testid="slash-recipe-insert-btn"
            onClick={() => {
              const prompt = renderWorkflowRecipePrompt(selectedRecipe, values);
              onApplyRecipe({
                prompt,
                recommendedMode: selectedRecipe.recommendedMode,
              });
            }}
            className="rounded-lg bg-[#E9E9EA] px-3 py-1 text-[12px] font-medium text-[#17171A] hover:bg-white cursor-pointer"
          >
            Préparer dans le message
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="slash-recipe-popover"
      className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-72 overflow-y-auto rounded-2xl border border-[#2A2A32] bg-[#16161A] p-2 shadow-2xl"
    >
      <div className="flex items-center justify-between px-2 pb-1.5 text-[11px] font-medium text-[#85858A]">
        <span>Recettes &amp; Commandes rapides (`/`)</span>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-1.5 py-0.5 hover:bg-[#232329] hover:text-white cursor-pointer"
        >
          Fermer
        </button>
      </div>
      {matched.length === 0 ? (
        <div className="px-3 py-2 text-[12.5px] text-[#78787E]">Aucune recette correspondante.</div>
      ) : (
        <div className="space-y-1">
          {matched.map((recipe) => (
            <button
              key={recipe.id}
              type="button"
              data-testid={`slash-recipe-item-${recipe.id}`}
              onClick={() => {
                if (recipe.variables.length === 0) {
                  onApplyRecipe({
                    prompt: renderWorkflowRecipePrompt(recipe, {}),
                    recommendedMode: recipe.recommendedMode,
                  });
                } else {
                  setSelectedRecipe(recipe);
                }
              }}
              className="flex w-full items-start justify-between gap-2 rounded-xl px-3 py-2 text-left transition-colors hover:bg-[#212127] cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <code className="text-[12.5px] font-semibold text-emerald-300">
                    {recipe.slashCommand}
                  </code>
                  <span className="truncate text-[13px] font-medium text-[#ECECEE]">
                    {recipe.title}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-1 text-[11.5px] text-[#8E8E95]">
                  {recipe.description}
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                  recipe.recommendedMode === "plan"
                    ? "bg-amber-500/15 text-amber-300"
                    : "bg-emerald-500/15 text-emerald-300"
                }`}
              >
                {recipe.recommendedMode === "plan" ? "Plan" : "Act"}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
