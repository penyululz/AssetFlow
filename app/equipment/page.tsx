import { redirect } from "next/navigation";

// /equipment is the old name for Inventory; old links keep working.
export default function EquipmentAlias() {
  redirect("/inventory");
}
