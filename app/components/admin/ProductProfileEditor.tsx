/**
 * v1.35: the QA generator's "Product profile" card — the structured fact
 * sheet every synthetic review is built from (product-profile.server.ts).
 *
 * The AI drafts it when a product is picked; the merchant reviews and edits
 * it here. Empty fields mean "unknown": the generator never describes an
 * unknown texture, scent or packaging. Unsaved edits are still used by the
 * next Estimate/Generate; "Save profile" keeps them for later launches.
 */
import { useEffect, useState } from "react";
import {
  Badge,
  Banner,
  BlockStack,
  Box,
  Button,
  ChoiceList,
  FormLayout,
  InlineStack,
  Select,
  Spinner,
  Text,
  TextField,
} from "@shopify/polaris";
import {
  HAIR_PROFILE_CATEGORIES,
  PROFILE_CATEGORIES,
  RESULTS_SEEN,
  SKIN_CONCERNS,
  TIME_USING,
} from "~/types/cellexia";
import type {
  ProductProfile,
  ProfileCategory,
  ResultsSeen,
  SkinConcern,
  TimeUsing,
} from "~/types/cellexia";
import { RESULTS_SEEN_LABELS, SKIN_CONCERN_LABELS, TIME_USING_LABELS } from "./labels";

const CATEGORY_LABELS: Record<ProfileCategory, string> = {
  face: "Face skincare",
  eye: "Eye area",
  body: "Body care",
  hair: "Hair care",
  scalp: "Scalp care",
  other: "Other",
};

/** MIRROR of the server's hair-safe result keys (product-profile.server.ts). */
const HAIR_RESULT_KEYS: readonly string[] = ["smoother", "hydration"];
const MAX_RESULTS = 6;

export type ProfileStatus = "idle" | "loading" | "analyzing" | "saving";

export interface ProductProfileEditorProps {
  profile: ProductProfile | null;
  onChange: (next: ProductProfile) => void;
  status: ProfileStatus;
  error: string | null;
  /** Stored-profile metadata, null when nothing is stored yet. */
  meta: { edited: boolean; stale: boolean } | null;
  dirty: boolean;
  /** Changes whenever a new profile arrives, re-seeding the list text areas. */
  resetKey: number;
  notes: string;
  onNotesChange: (value: string) => void;
  onAnalyze: () => void;
  onSave: () => void;
  aiReady: boolean;
}

function linesToList(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function ProductProfileEditor({
  profile,
  onChange,
  status,
  error,
  meta,
  dirty,
  resetKey,
  notes,
  onNotesChange,
  onAnalyze,
  onSave,
  aiReady,
}: ProductProfileEditorProps) {
  const [showDetails, setShowDetails] = useState(false);
  // List fields keep their raw text locally so typing a new line is not
  // swallowed by the list round-trip; re-seeded when a new profile arrives.
  const [benefitsText, setBenefitsText] = useState("");
  const [drawbacksText, setDrawbacksText] = useState("");
  useEffect(() => {
    setBenefitsText((profile?.secondaryBenefits ?? []).join("\n"));
    setDrawbacksText((profile?.drawbacks ?? []).join("\n"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const busy = status !== "idle";
  const patch = (changes: Partial<ProductProfile>) => {
    if (profile) onChange({ ...profile, ...changes });
  };
  const hair = profile ? HAIR_PROFILE_CATEGORIES.includes(profile.category) : false;
  const resultKeyOptions = RESULTS_SEEN.filter(
    (key) => key !== "too_early" && (!hair || HAIR_RESULT_KEYS.includes(key)),
  ).map((key) => ({ label: RESULTS_SEEN_LABELS[key] ?? key, value: key }));
  const timeOptions = TIME_USING.map((key) => ({
    label: TIME_USING_LABELS[key] ?? key,
    value: key,
  }));

  const header = (
    <InlineStack align="space-between" blockAlign="center" wrap>
      <InlineStack gap="200" blockAlign="center">
        <Text as="h3" variant="headingSm">
          Product profile
        </Text>
        {profile && meta?.edited ? <Badge tone="info">Edited</Badge> : null}
        {profile && meta && !meta.edited ? <Badge>AI draft</Badge> : null}
        {dirty ? <Badge tone="attention">Unsaved changes</Badge> : null}
        {busy ? <Spinner size="small" accessibilityLabel="Working on the product profile" /> : null}
      </InlineStack>
      <InlineStack gap="200">
        <Button size="slim" onClick={onAnalyze} disabled={busy || !aiReady}>
          {profile ? "Re-draft with AI" : "Draft with AI"}
        </Button>
        <Button
          size="slim"
          variant="primary"
          onClick={onSave}
          disabled={busy || !profile || !dirty || !profile.primaryPurpose.trim()}
        >
          Save profile
        </Button>
      </InlineStack>
    </InlineStack>
  );

  const notesField = (
    <TextField
      label="Notes for the analysis (optional)"
      value={notes}
      onChange={onNotesChange}
      multiline={2}
      maxLength={2000}
      showCharacterCount
      autoComplete="off"
      placeholder="E.g. Lightweight leave-in serum for thinning hair. Key actives: caffeine and biotin. Applied to a towel-dried scalp morning and night. Light herbal scent. Visible fullness after 6 to 8 weeks."
      helpText="Anything the AI should know beyond the Shopify description. Used when the profile is drafted; press Re-draft after changing it."
    />
  );

  return (
    <Box padding="300" borderWidth="025" borderColor="border" borderRadius="200">
      <BlockStack gap="300">
        {header}
        <Text as="p" variant="bodySm" tone="subdued">
          Every review is built from this profile: what the product is for, the results it
          realistically delivers and when, and the only product details reviewers may mention.
          Leave a field empty when it is unknown — reviews will not describe it.
        </Text>

        {meta?.stale && profile ? (
          <Banner tone="warning" title="The product description changed since this profile was drafted">
            <Text as="p">
              {meta.edited
                ? "Your edits were kept. Re-draft with AI to pick up the new description (this replaces your edits)."
                : "Re-draft with AI to pick up the new description."}
            </Text>
          </Banner>
        ) : null}
        {error ? (
          <Banner tone="critical" title="The product profile could not be drafted">
            <Text as="p">
              {error} Generation still works: the job drafts a profile itself, or plans from the
              product description alone.
            </Text>
          </Banner>
        ) : null}

        {status === "analyzing" && !profile ? (
          <Text as="p" tone="subdued">
            Reading the product description and drafting the profile…
          </Text>
        ) : null}

        {!profile && status === "idle" ? (
          <Text as="p" tone="subdued">
            {aiReady
              ? "No profile yet for this product. Draft one with AI, then review it."
              : "The AI key is missing, so no profile can be drafted. Reviews will be planned from the product description alone."}
          </Text>
        ) : null}

        {profile ? (
          <FormLayout>
            <FormLayout.Group>
              <Select
                label="Category"
                options={PROFILE_CATEGORIES.map((c) => ({ label: CATEGORY_LABELS[c], value: c }))}
                value={profile.category}
                onChange={(value) => {
                  const category = value as ProfileCategory;
                  const toHair = HAIR_PROFILE_CATEGORIES.includes(category);
                  patch({
                    category,
                    // Hair reviews carry no skin-concern tags and only hair-safe results.
                    ...(toHair
                      ? {
                          targetConcerns: [],
                          expectedResults: profile.expectedResults.filter((r) =>
                            HAIR_RESULT_KEYS.includes(r.key),
                          ),
                        }
                      : {}),
                  });
                }}
                disabled={busy}
              />
              <TextField
                label="What it is"
                value={profile.productNoun}
                onChange={(value) => patch({ productNoun: value })}
                maxLength={40}
                autoComplete="off"
                helpText="E.g. night cream, serum, hair mask"
                disabled={busy}
              />
              <TextField
                label="Area"
                value={profile.area}
                onChange={(value) => patch({ area: value })}
                maxLength={40}
                autoComplete="off"
                helpText="E.g. skin, under-eye area, hair and scalp"
                disabled={busy}
              />
            </FormLayout.Group>
            <FormLayout.Group>
              <TextField
                label="Sold as"
                value={profile.unitNoun}
                onChange={(value) => patch({ unitNoun: value.toLowerCase() })}
                maxLength={24}
                autoComplete="off"
                helpText="One purchased unit, e.g. jar, bottle, tube. Empty if unknown: reviews then never name the container."
                disabled={busy}
              />
              <TextField
                label="One unit lasts about (weeks)"
                type="number"
                min={0}
                max={104}
                value={profile.supplyWeeks > 0 ? String(profile.supplyWeeks) : ""}
                onChange={(value) => {
                  const n = Number.parseInt(value, 10);
                  patch({ supplyWeeks: Number.isFinite(n) ? Math.min(104, Math.max(0, n)) : 0 });
                }}
                autoComplete="off"
                helpText="With the directed use. Each reviewer's usage time and how many they bought (first jar, reordered, bought three at once) add up with this. Empty if unknown."
                disabled={busy}
              />
            </FormLayout.Group>
            <TextField
              label="What it is for"
              value={profile.primaryPurpose}
              onChange={(value) => patch({ primaryPurpose: value })}
              maxLength={200}
              autoComplete="off"
              requiredIndicator
              error={profile.primaryPurpose.trim() ? undefined : "Say what the product is mainly for"}
              helpText="Most reviews center on this. One sentence, the way a shopper would say it."
              disabled={busy}
            />
            <TextField
              label="Other benefits"
              value={benefitsText}
              onChange={(value) => {
                setBenefitsText(value);
                patch({ secondaryBenefits: linesToList(value).slice(0, 6) });
              }}
              multiline={2}
              autoComplete="off"
              helpText="One per line. About a third of the reviews focus on one of these."
              disabled={busy}
            />

            <BlockStack gap="200">
              <Text as="p" variant="bodyMd" fontWeight="medium">
                Results reviewers report
              </Text>
              <Text as="p" variant="bodySm" tone="subdued">
                The main result first. A result only appears in reviews from reviewers who have used
                the product at least as long as its earliest time.
              </Text>
              {profile.expectedResults.map((result, index) => (
                <InlineStack key={`${result.key}-${index}`} gap="200" blockAlign="end" wrap={false}>
                  <Box minWidth="170px">
                    <Select
                      label="Result"
                      labelHidden={index > 0}
                      options={resultKeyOptions}
                      value={result.key}
                      onChange={(value) => {
                        const next = [...profile.expectedResults];
                        next[index] = { ...result, key: value as ResultsSeen };
                        patch({ expectedResults: next });
                      }}
                      disabled={busy}
                    />
                  </Box>
                  <Box width="100%">
                    <TextField
                      label="In the product's own words"
                      labelHidden={index > 0}
                      value={result.phrase}
                      onChange={(value) => {
                        const next = [...profile.expectedResults];
                        next[index] = { ...result, phrase: value };
                        patch({ expectedResults: next });
                      }}
                      maxLength={120}
                      autoComplete="off"
                      disabled={busy}
                    />
                  </Box>
                  <Box minWidth="150px">
                    <Select
                      label="Visible from"
                      labelHidden={index > 0}
                      options={timeOptions}
                      value={result.earliest}
                      onChange={(value) => {
                        const next = [...profile.expectedResults];
                        next[index] = { ...result, earliest: value as TimeUsing };
                        patch({ expectedResults: next });
                      }}
                      disabled={busy}
                    />
                  </Box>
                  <Button
                    size="slim"
                    variant="tertiary"
                    tone="critical"
                    onClick={() =>
                      patch({ expectedResults: profile.expectedResults.filter((_, i) => i !== index) })
                    }
                    disabled={busy}
                    accessibilityLabel={`Remove result ${index + 1}`}
                  >
                    Remove
                  </Button>
                </InlineStack>
              ))}
              {profile.expectedResults.length < MAX_RESULTS ? (
                <InlineStack>
                  <Button
                    size="slim"
                    onClick={() => {
                      const used = new Set(profile.expectedResults.map((r) => r.key));
                      const key = resultKeyOptions.find((o) => !used.has(o.value as ResultsSeen))?.value;
                      if (!key) return;
                      patch({
                        expectedResults: [
                          ...profile.expectedResults,
                          { key: key as ResultsSeen, phrase: "", earliest: "w1_4" },
                        ],
                      });
                    }}
                    disabled={busy || profile.expectedResults.length >= resultKeyOptions.length}
                  >
                    Add result
                  </Button>
                </InlineStack>
              ) : null}
            </BlockStack>

            <InlineStack>
              <Button variant="plain" onClick={() => setShowDetails((open) => !open)}>
                {showDetails ? "Hide details" : "How it works, texture, scent, packaging…"}
              </Button>
            </InlineStack>

            {showDetails ? (
              <BlockStack gap="300">
                <TextField
                  label="How it works"
                  value={profile.howItWorks}
                  onChange={(value) => patch({ howItWorks: value })}
                  maxLength={300}
                  autoComplete="off"
                  helpText="Key ingredients or mechanism, only as the product states them"
                  disabled={busy}
                />
                <TextField
                  label="How it is used"
                  value={profile.application}
                  onChange={(value) => patch({ application: value })}
                  maxLength={200}
                  autoComplete="off"
                  helpText="How, when and how much"
                  disabled={busy}
                />
                <FormLayout.Group>
                  <TextField
                    label="Texture"
                    value={profile.texture}
                    onChange={(value) => patch({ texture: value })}
                    maxLength={120}
                    autoComplete="off"
                    disabled={busy}
                  />
                  <TextField
                    label="Scent"
                    value={profile.scent}
                    onChange={(value) => patch({ scent: value })}
                    maxLength={120}
                    autoComplete="off"
                    helpText="How it smells. Never 'fragrance-free': reviews must not claim an absence of scent."
                    disabled={busy}
                  />
                  <TextField
                    label="Packaging"
                    value={profile.packaging}
                    onChange={(value) => patch({ packaging: value })}
                    maxLength={120}
                    autoComplete="off"
                    helpText="Container type and size"
                    disabled={busy}
                  />
                </FormLayout.Group>
                <FormLayout.Group>
                  <TextField
                    label="Noticeable early on"
                    value={profile.timeline.early}
                    onChange={(value) => patch({ timeline: { ...profile.timeline, early: value } })}
                    maxLength={200}
                    autoComplete="off"
                    disabled={busy}
                  />
                  <TextField
                    label="After about a month"
                    value={profile.timeline.oneMonth}
                    onChange={(value) => patch({ timeline: { ...profile.timeline, oneMonth: value } })}
                    maxLength={200}
                    autoComplete="off"
                    disabled={busy}
                  />
                  <TextField
                    label="After about three months"
                    value={profile.timeline.threeMonths}
                    onChange={(value) =>
                      patch({ timeline: { ...profile.timeline, threeMonths: value } })
                    }
                    maxLength={200}
                    autoComplete="off"
                    disabled={busy}
                  />
                </FormLayout.Group>
                {!hair ? (
                  <ChoiceList
                    title="Concerns it targets"
                    allowMultiple
                    choices={SKIN_CONCERNS.map((c) => ({ label: SKIN_CONCERN_LABELS[c] ?? c, value: c }))}
                    selected={profile.targetConcerns}
                    onChange={(selected) =>
                      patch({
                        targetConcerns: SKIN_CONCERNS.filter((c) => selected.includes(c)) as SkinConcern[],
                      })
                    }
                    disabled={busy}
                  />
                ) : null}
                <TextField
                  label="Plausible minor drawbacks"
                  value={drawbacksText}
                  onChange={(value) => {
                    setDrawbacksText(value);
                    patch({ drawbacks: linesToList(value).slice(0, 6) });
                  }}
                  multiline={2}
                  autoComplete="off"
                  helpText="One per line, e.g. the price, results take a few weeks. Used only in 1 to 4 star reviews, never in 5 star ones."
                  disabled={busy}
                />
              </BlockStack>
            ) : null}
          </FormLayout>
        ) : null}

        {notesField}
      </BlockStack>
    </Box>
  );
}
