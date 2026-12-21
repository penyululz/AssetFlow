import type pg from "pg";
import { DEFAULT_TAG_PREFIXES } from "../../domain/tag-prefixes";
import manifest from "./reference.json";
import { seedEdition } from "../edition";

type Option = { key: string; label: string; description?: string };
type Row = { field: string; key: string; label: string; description: string | null; parentKey: string | null; sort: number };

const FIELD_LABELS: Record<string, string> = {
  product_group: "Product groups",
  product_category: "Categories",
  product_type: "Product types",
  inventory_kind: "Inventory kinds",
  tracking_mode: "Tracking modes",
  location_type: "Location types",
};

/** Every required choice from the manifest, flattened, parents before children. */
export function referenceRows(): { fields: { key: string; label: string; description: string | null; selection: string | null; storedOn: string | null }[]; options: Row[] } {
  const fields = Object.entries(FIELD_LABELS).map(([key, label]) => ({ key, label, description: null as string | null, selection: null as string | null, storedOn: null as string | null }));
  const options: Row[] = [];
  const flat = (field: string, list: Option[]) => list.forEach((option, sort) => options.push({ field, key: option.key, label: option.label, description: option.description ?? null, parentKey: null, sort }));

  manifest.productGroups.forEach((group, g) => {
    options.push({ field: "product_group", key: group.key, label: group.label, description: null, parentKey: null, sort: g });
    group.categories.forEach((category, c) => {
      options.push({ field: "product_category", key: category.key, label: category.label, description: null, parentKey: group.key, sort: c });
      category.types.forEach((type, t) => options.push({ field: "product_type", key: type.key, label: type.label, description: null, parentKey: category.key, sort: t }));
    });
  });
  flat("inventory_kind", manifest.inventoryKinds);
  flat("tracking_mode", manifest.trackingModes);
  flat("location_type", manifest.locationTypes);
  for (const facet of manifest.licenseFacets) {
    fields.push({ key: `license.${facet.key}`, label: `Licence: ${facet.label}`, description: null, selection: facet.key === "program_tags" ? "multiple" : "single", storedOn: "license" });
    flat(`license.${facet.key}`, facet.options);
  }
  for (const field of manifest.assessmentFields) {
    fields.push({ key: field.key, label: field.label, description: field.description, selection: field.selection, storedOn: field.storedOn });
    flat(field.key, field.options);
  }
  return { fields, options };
}

/**
 * Adds any required field or choice that is missing. Safe to run at every start and after every upgrade:
 * existing rows are matched on their permanent key and are never updated, so the operator's
 * rename, reorder, move or archive is kept.
 */
export async function seedReferenceData(pool: pg.Pool): Promise<{ added: number }> {
  const { fields, options } = referenceRows();
  const client = await pool.connect();
  let added = 0;
  try {
    await client.query("begin");
    for (const [sort, field] of fields.entries()) {
      await client.query(
        "insert into ref_fields (key, label, description, selection, stored_on, sort_order) values ($1, $2, $3, $4, $5, $6) on conflict (key) do nothing",
        [field.key, field.label, field.description, field.selection, field.storedOn, sort],
      );
    }
    for (const option of options) {
      // A product type starts with its tag prefix; like every other value here, it is set only when the choice is first added.
      const result = await client.query(
        `insert into ref_options (field, seed_key, label, description, parent_id, sort_order, tag_prefix)
         values ($1, $2, $3, $4, (select id from ref_options where seed_key = $5), $6, $7) on conflict (seed_key) do nothing`,
        [option.field, option.key, option.label, option.description, option.parentKey, option.sort, option.field === "product_type" ? (DEFAULT_TAG_PREFIXES[option.key] ?? null) : null],
      );
      added += result.rowCount ?? 0;
    }
    added += await seedEdition(client);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return { added };
}