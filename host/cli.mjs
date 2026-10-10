var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// hosting/config.ts
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
function paths(root = dataDir()) {
  return {
    root,
    secretsDir: path.join(root, "secrets"),
    adminSecrets: path.join(root, "secrets", "admin.bin"),
    configDir: path.join(root, "config"),
    config: path.join(root, "config", "host.json"),
    appSecrets: path.join(root, "config", "app.bin"),
    stateDir: path.join(root, "state"),
    lock: path.join(root, "secrets", "maintenance.lock"),
    // Exists only while a database cluster is being created: holds the one-time password file initdb reads.
    bootstrapDir: path.join(root, "bootstrap"),
    pgdata: path.join(root, "pgdata"),
    files: path.join(root, "files"),
    backups: path.join(root, "backups"),
    logs: path.join(root, "logs")
  };
}
function programs(root = installDir()) {
  const tools = process.env.AM_TOOLS_DIR ?? (existsSync(path.join(root, "runtime")) ? path.join(root, "runtime") : path.join(root, ".tools"));
  return {
    node: path.join(tools, "node", "node.exe"),
    pgBin: path.join(tools, "pgsql", "bin"),
    next: path.join(root, "node_modules", "next", "dist", "bin", "next"),
    migrations: path.join(root, "drizzle"),
    /** The built engine. It exists only after `npm run build:host`. */
    hostCli: path.join(root, "host", "cli.mjs"),
    app: root
  };
}
function tidyHostName(name) {
  const label = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return label || "assets";
}
function validateConfig(value) {
  const source = value ?? {};
  const ports = source.ports ?? {};
  const problems = [];
  if (typeof source.hostId !== "string" || !/^[0-9a-f]{6}$/.test(source.hostId)) problems.push("hostId");
  if (typeof source.name !== "string" || tidyHostName(source.name) !== source.name) problems.push("name");
  if (source.advertisedName !== null && (typeof source.advertisedName !== "string" || !/^[a-z0-9][a-z0-9()-]{0,62}$/.test(source.advertisedName))) problems.push("advertisedName");
  for (const key of ["database", "app", "https", "local"]) if (!isPort(ports[key])) problems.push(`ports.${key}`);
  if (new Set(["database", "app", "https", "local"].map((key) => ports[key])).size !== 4) problems.push("ports (two are the same)");
  if (typeof source.database !== "string" || !/^[a-z][a-z0-9_]{0,50}$/.test(source.database)) problems.push("database");
  if (typeof source.discovery !== "boolean") problems.push("discovery");
  if (problems.length) throw new Error(`The settings file is not usable (${problems.join(", ")}). Restore it from a backup of the data folder, or start with a new data folder.`);
  return {
    hostId: source.hostId,
    name: source.name,
    advertisedName: source.advertisedName,
    ports: { database: ports.database, app: ports.app, https: ports.https, local: ports.local },
    database: source.database,
    discovery: source.discovery
  };
}
function readConfig(root = dataDir()) {
  const file = paths(root).config;
  if (!existsSync(file)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("The settings file cannot be read. Restore it from a backup of the data folder, or start with a new data folder.");
  }
  return validateConfig(parsed);
}
function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, JSON.stringify(value, null, 2));
  renameSync(partial, file);
}
function requireRealFolder(folder) {
  if (existsSync(folder) && lstatSync(folder).isSymbolicLink()) throw new Error(`${folder} is a link to another place. The data folder must be a real folder.`);
}
var DEFAULT_PORTS, dataDir, installDir, isPort, writeConfig;
var init_config = __esm({
  "hosting/config.ts"() {
    "use strict";
    DEFAULT_PORTS = { database: 54329, app: 3100, https: 8443, local: 8444 };
    dataDir = () => process.env.AM_DATA_DIR ?? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "AssetManagement");
    installDir = () => process.env.AM_INSTALL_DIR ?? path.resolve(import.meta.dirname, "..");
    isPort = (value) => Number.isInteger(value) && value >= 1024 && value <= 65535;
    writeConfig = (config, root = dataDir()) => writeJson(paths(root).config, validateConfig(config));
  }
});

// lib/db/seed/reference.json
var reference_default;
var init_reference = __esm({
  "lib/db/seed/reference.json"() {
    reference_default = {
      note: "Required reference data from the combined implementation brief, appendices A to C. Keys are permanent identities: labels may be renamed by an administrator, keys never change. Seeding inserts missing keys only and never overwrites an edited row.",
      productGroups: [
        {
          key: "product_group.it",
          label: "IT assets",
          categories: [
            {
              key: "product_category.computing",
              label: "Computing",
              types: [
                {
                  key: "product_type.computing.desktop_computer",
                  label: "Desktop computer"
                },
                {
                  key: "product_type.computing.workstation",
                  label: "Workstation"
                },
                {
                  key: "product_type.computing.laptop",
                  label: "Laptop"
                },
                {
                  key: "product_type.computing.thin_client",
                  label: "Thin client"
                },
                {
                  key: "product_type.computing.mini_pc",
                  label: "Mini PC"
                },
                {
                  key: "product_type.computing.tablet",
                  label: "Tablet"
                },
                {
                  key: "product_type.computing.smartphone",
                  label: "Smartphone"
                }
              ]
            },
            {
              key: "product_category.servers_storage",
              label: "Servers and storage",
              types: [
                {
                  key: "product_type.servers_storage.rack_server",
                  label: "Rack server"
                },
                {
                  key: "product_type.servers_storage.tower_server",
                  label: "Tower server"
                },
                {
                  key: "product_type.servers_storage.blade_server",
                  label: "Blade server"
                },
                {
                  key: "product_type.servers_storage.blade_chassis",
                  label: "Blade chassis"
                },
                {
                  key: "product_type.servers_storage.nas_appliance",
                  label: "NAS appliance"
                },
                {
                  key: "product_type.servers_storage.san_storage_array",
                  label: "SAN storage array"
                },
                {
                  key: "product_type.servers_storage.tape_library",
                  label: "Tape library"
                },
                {
                  key: "product_type.servers_storage.external_storage_drive",
                  label: "External storage drive"
                }
              ]
            },
            {
              key: "product_category.networking",
              label: "Networking",
              types: [
                {
                  key: "product_type.networking.router",
                  label: "Router"
                },
                {
                  key: "product_type.networking.network_switch",
                  label: "Network switch"
                },
                {
                  key: "product_type.networking.wireless_access_point",
                  label: "Wireless access point"
                },
                {
                  key: "product_type.networking.wireless_controller",
                  label: "Wireless controller"
                },
                {
                  key: "product_type.networking.firewall_appliance",
                  label: "Firewall appliance"
                },
                {
                  key: "product_type.networking.modem",
                  label: "Modem"
                },
                {
                  key: "product_type.networking.optical_network_terminal",
                  label: "Optical network terminal"
                },
                {
                  key: "product_type.networking.load_balancer",
                  label: "Load balancer"
                },
                {
                  key: "product_type.networking.vpn_appliance",
                  label: "VPN appliance"
                }
              ]
            },
            {
              key: "product_category.printing_scanning",
              label: "Printing and scanning",
              types: [
                {
                  key: "product_type.printing_scanning.laser_printer",
                  label: "Laser printer"
                },
                {
                  key: "product_type.printing_scanning.inkjet_printer",
                  label: "Inkjet printer"
                },
                {
                  key: "product_type.printing_scanning.multifunction_printer",
                  label: "Multifunction printer"
                },
                {
                  key: "product_type.printing_scanning.label_printer",
                  label: "Label printer"
                },
                {
                  key: "product_type.printing_scanning.plotter",
                  label: "Plotter"
                },
                {
                  key: "product_type.printing_scanning.document_scanner",
                  label: "Document scanner"
                },
                {
                  key: "product_type.printing_scanning.barcode_scanner",
                  label: "Barcode scanner"
                }
              ]
            },
            {
              key: "product_category.communications",
              label: "Communications",
              types: [
                {
                  key: "product_type.communications.ip_phone",
                  label: "IP phone"
                },
                {
                  key: "product_type.communications.conference_phone",
                  label: "Conference phone"
                },
                {
                  key: "product_type.communications.pbx_appliance",
                  label: "PBX appliance"
                },
                {
                  key: "product_type.communications.voip_gateway",
                  label: "VoIP gateway"
                },
                {
                  key: "product_type.communications.video_conferencing_endpoint",
                  label: "Video-conferencing endpoint"
                }
              ]
            },
            {
              key: "product_category.peripherals",
              label: "Computer peripherals",
              types: [
                {
                  key: "product_type.peripherals.monitor",
                  label: "Monitor"
                },
                {
                  key: "product_type.peripherals.keyboard",
                  label: "Keyboard"
                },
                {
                  key: "product_type.peripherals.mouse",
                  label: "Mouse"
                },
                {
                  key: "product_type.peripherals.docking_station",
                  label: "Docking station"
                },
                {
                  key: "product_type.peripherals.webcam",
                  label: "Webcam"
                },
                {
                  key: "product_type.peripherals.headset",
                  label: "Headset"
                },
                {
                  key: "product_type.peripherals.graphics_tablet",
                  label: "Graphics tablet"
                },
                {
                  key: "product_type.peripherals.usb_hub",
                  label: "USB hub"
                },
                {
                  key: "product_type.peripherals.smart_card_reader",
                  label: "Smart-card reader"
                }
              ]
            }
          ]
        },
        {
          key: "product_group.non_it",
          label: "Non-IT assets",
          categories: [
            {
              key: "product_category.audiovisual",
              label: "Audiovisual",
              types: [
                {
                  key: "product_type.audiovisual.projector",
                  label: "Projector"
                },
                {
                  key: "product_type.audiovisual.projection_screen",
                  label: "Projection screen"
                },
                {
                  key: "product_type.audiovisual.interactive_display",
                  label: "Interactive display"
                },
                {
                  key: "product_type.audiovisual.television",
                  label: "Television"
                },
                {
                  key: "product_type.audiovisual.document_camera",
                  label: "Document camera"
                },
                {
                  key: "product_type.audiovisual.camera",
                  label: "Camera"
                },
                {
                  key: "product_type.audiovisual.microphone",
                  label: "Microphone"
                },
                {
                  key: "product_type.audiovisual.speaker",
                  label: "Speaker"
                },
                {
                  key: "product_type.audiovisual.amplifier",
                  label: "Amplifier"
                },
                {
                  key: "product_type.audiovisual.audio_mixer",
                  label: "Audio mixer"
                },
                {
                  key: "product_type.audiovisual.av_switcher",
                  label: "AV switcher"
                }
              ]
            },
            {
              key: "product_category.lab_test",
              label: "Laboratory and test equipment",
              types: [
                {
                  key: "product_type.lab_test.multimeter",
                  label: "Multimeter"
                },
                {
                  key: "product_type.lab_test.oscilloscope",
                  label: "Oscilloscope"
                },
                {
                  key: "product_type.lab_test.bench_power_supply",
                  label: "Bench power supply"
                },
                {
                  key: "product_type.lab_test.function_generator",
                  label: "Function generator"
                },
                {
                  key: "product_type.lab_test.network_cable_tester",
                  label: "Network cable tester"
                },
                {
                  key: "product_type.lab_test.cable_certifier",
                  label: "Cable certifier"
                },
                {
                  key: "product_type.lab_test.optical_power_meter",
                  label: "Optical power meter"
                },
                {
                  key: "product_type.lab_test.electronics_trainer",
                  label: "Electronics trainer"
                },
                {
                  key: "product_type.lab_test.teaching_demonstration_unit",
                  label: "Teaching demonstration unit"
                }
              ]
            },
            {
              key: "product_category.hand_tools",
              label: "Tools",
              types: [
                {
                  key: "product_type.hand_tools.screwdriver_set",
                  label: "Screwdriver set"
                },
                {
                  key: "product_type.hand_tools.crimping_tool",
                  label: "Crimping tool"
                },
                {
                  key: "product_type.hand_tools.cable_stripper",
                  label: "Cable stripper"
                },
                {
                  key: "product_type.hand_tools.punch_down_tool",
                  label: "Punch-down tool"
                },
                {
                  key: "product_type.hand_tools.pliers",
                  label: "Pliers"
                },
                {
                  key: "product_type.hand_tools.soldering_station",
                  label: "Soldering station"
                },
                {
                  key: "product_type.hand_tools.drill",
                  label: "Drill"
                },
                {
                  key: "product_type.hand_tools.tool_kit",
                  label: "Tool kit"
                }
              ]
            },
            {
              key: "product_category.furniture",
              label: "Furniture and storage",
              types: [
                {
                  key: "product_type.furniture.desk",
                  label: "Desk"
                },
                {
                  key: "product_type.furniture.chair",
                  label: "Chair"
                },
                {
                  key: "product_type.furniture.laboratory_bench",
                  label: "Laboratory bench"
                },
                {
                  key: "product_type.furniture.cabinet",
                  label: "Cabinet"
                },
                {
                  key: "product_type.furniture.locker",
                  label: "Locker"
                },
                {
                  key: "product_type.furniture.shelving_unit",
                  label: "Shelving unit"
                },
                {
                  key: "product_type.furniture.mobile_trolley",
                  label: "Mobile trolley"
                },
                {
                  key: "product_type.furniture.whiteboard",
                  label: "Whiteboard"
                }
              ]
            },
            {
              key: "product_category.power_facilities",
              label: "Power and facilities equipment",
              types: [
                {
                  key: "product_type.power_facilities.server_rack",
                  label: "Server rack"
                },
                {
                  key: "product_type.power_facilities.rack_enclosure",
                  label: "Rack enclosure"
                },
                {
                  key: "product_type.power_facilities.ups",
                  label: "UPS"
                },
                {
                  key: "product_type.power_facilities.power_distribution_unit",
                  label: "Power distribution unit"
                },
                {
                  key: "product_type.power_facilities.surge_protector",
                  label: "Surge protector"
                },
                {
                  key: "product_type.power_facilities.generator",
                  label: "Generator"
                },
                {
                  key: "product_type.power_facilities.air_conditioning_unit",
                  label: "Air-conditioning unit"
                },
                {
                  key: "product_type.power_facilities.precision_cooling_unit",
                  label: "Precision cooling unit"
                },
                {
                  key: "product_type.power_facilities.dehumidifier",
                  label: "Dehumidifier"
                },
                {
                  key: "product_type.power_facilities.environmental_sensor",
                  label: "Environmental sensor"
                }
              ]
            },
            {
              key: "product_category.security_safety",
              label: "Security and safety equipment",
              types: [
                {
                  key: "product_type.security_safety.cctv_camera",
                  label: "CCTV camera"
                },
                {
                  key: "product_type.security_safety.video_recorder",
                  label: "Video recorder"
                },
                {
                  key: "product_type.security_safety.access_control_reader",
                  label: "Access-control reader"
                },
                {
                  key: "product_type.security_safety.alarm_panel",
                  label: "Alarm panel"
                },
                {
                  key: "product_type.security_safety.fire_extinguisher",
                  label: "Fire extinguisher"
                },
                {
                  key: "product_type.security_safety.first_aid_cabinet",
                  label: "First-aid cabinet"
                },
                {
                  key: "product_type.security_safety.safety_equipment",
                  label: "Safety equipment"
                }
              ]
            },
            {
              key: "product_category.office_appliances",
              label: "Office equipment and appliances",
              types: [
                {
                  key: "product_type.office_appliances.shredder",
                  label: "Shredder"
                },
                {
                  key: "product_type.office_appliances.laminator",
                  label: "Laminator"
                },
                {
                  key: "product_type.office_appliances.binding_machine",
                  label: "Binding machine"
                },
                {
                  key: "product_type.office_appliances.vacuum_cleaner",
                  label: "Vacuum cleaner"
                },
                {
                  key: "product_type.office_appliances.refrigerator",
                  label: "Refrigerator"
                },
                {
                  key: "product_type.office_appliances.water_dispenser",
                  label: "Water dispenser"
                }
              ]
            },
            {
              key: "product_category.transport",
              label: "Transport equipment",
              types: [
                {
                  key: "product_type.transport.vehicle",
                  label: "Vehicle"
                },
                {
                  key: "product_type.transport.motorcycle",
                  label: "Motorcycle"
                },
                {
                  key: "product_type.transport.bicycle",
                  label: "Bicycle"
                },
                {
                  key: "product_type.transport.forklift",
                  label: "Forklift"
                },
                {
                  key: "product_type.transport.material_handling_cart",
                  label: "Material-handling cart"
                }
              ]
            }
          ]
        },
        {
          key: "product_group.parts_supplies",
          label: "Parts and supplies",
          categories: [
            {
              key: "product_category.computer_parts",
              label: "Computer components",
              types: [
                {
                  key: "product_type.computer_parts.ram_module",
                  label: "RAM module"
                },
                {
                  key: "product_type.computer_parts.processor",
                  label: "Processor"
                },
                {
                  key: "product_type.computer_parts.motherboard",
                  label: "Motherboard"
                },
                {
                  key: "product_type.computer_parts.graphics_card",
                  label: "Graphics card"
                },
                {
                  key: "product_type.computer_parts.network_interface_card",
                  label: "Network interface card"
                },
                {
                  key: "product_type.computer_parts.ssd",
                  label: "SSD"
                },
                {
                  key: "product_type.computer_parts.hard_disk",
                  label: "Hard disk"
                },
                {
                  key: "product_type.computer_parts.power_supply",
                  label: "Power supply"
                },
                {
                  key: "product_type.computer_parts.cooling_fan",
                  label: "Cooling fan"
                },
                {
                  key: "product_type.computer_parts.heatsink",
                  label: "Heatsink"
                }
              ]
            },
            {
              key: "product_category.cables_connectors",
              label: "Cables and connectors",
              types: [
                {
                  key: "product_type.cables_connectors.ethernet_patch_cable",
                  label: "Ethernet patch cable"
                },
                {
                  key: "product_type.cables_connectors.fiber_patch_cable",
                  label: "Fiber patch cable"
                },
                {
                  key: "product_type.cables_connectors.hdmi_cable",
                  label: "HDMI cable"
                },
                {
                  key: "product_type.cables_connectors.displayport_cable",
                  label: "DisplayPort cable"
                },
                {
                  key: "product_type.cables_connectors.vga_cable",
                  label: "VGA cable"
                },
                {
                  key: "product_type.cables_connectors.usb_cable",
                  label: "USB cable"
                },
                {
                  key: "product_type.cables_connectors.power_cable",
                  label: "Power cable"
                },
                {
                  key: "product_type.cables_connectors.display_adapter",
                  label: "Display adapter"
                },
                {
                  key: "product_type.cables_connectors.plug_adapter",
                  label: "Plug adapter"
                },
                {
                  key: "product_type.cables_connectors.patch_panel",
                  label: "Patch panel"
                },
                {
                  key: "product_type.cables_connectors.wall_faceplate",
                  label: "Wall faceplate"
                },
                {
                  key: "product_type.cables_connectors.network_connector",
                  label: "Network connector"
                }
              ]
            },
            {
              key: "product_category.consumable_supplies",
              label: "Consumable supplies",
              types: [
                {
                  key: "product_type.consumable_supplies.toner_cartridge",
                  label: "Toner cartridge"
                },
                {
                  key: "product_type.consumable_supplies.ink_cartridge",
                  label: "Ink cartridge"
                },
                {
                  key: "product_type.consumable_supplies.printer_paper",
                  label: "Printer paper"
                },
                {
                  key: "product_type.consumable_supplies.label_roll",
                  label: "Label roll"
                },
                {
                  key: "product_type.consumable_supplies.battery",
                  label: "Battery"
                },
                {
                  key: "product_type.consumable_supplies.cmos_battery",
                  label: "CMOS battery"
                },
                {
                  key: "product_type.consumable_supplies.cleaning_fluid",
                  label: "Cleaning fluid"
                },
                {
                  key: "product_type.consumable_supplies.cleaning_cloth",
                  label: "Cleaning cloth"
                },
                {
                  key: "product_type.consumable_supplies.cable_tie",
                  label: "Cable tie"
                },
                {
                  key: "product_type.consumable_supplies.thermal_paste",
                  label: "Thermal paste"
                },
                {
                  key: "product_type.consumable_supplies.solder",
                  label: "Solder"
                },
                {
                  key: "product_type.consumable_supplies.disposable_gloves",
                  label: "Disposable gloves"
                }
              ]
            }
          ]
        },
        {
          key: "product_group.software_services",
          label: "Software and services",
          categories: [
            {
              key: "product_category.software",
              label: "Software",
              types: [
                {
                  key: "product_type.software.operating_system",
                  label: "Operating system"
                },
                {
                  key: "product_type.software.office_productivity",
                  label: "Office productivity"
                },
                {
                  key: "product_type.software.creative_design",
                  label: "Creative design"
                },
                {
                  key: "product_type.software.cad_and_engineering",
                  label: "CAD and engineering"
                },
                {
                  key: "product_type.software.development_tool",
                  label: "Development tool"
                },
                {
                  key: "product_type.software.database_software",
                  label: "Database software"
                },
                {
                  key: "product_type.software.cybersecurity_software",
                  label: "Cybersecurity software"
                },
                {
                  key: "product_type.software.backup_software",
                  label: "Backup software"
                },
                {
                  key: "product_type.software.virtualization_software",
                  label: "Virtualization software"
                },
                {
                  key: "product_type.software.device_management",
                  label: "Device management"
                },
                {
                  key: "product_type.software.learning_platform",
                  label: "Learning platform"
                },
                {
                  key: "product_type.software.business_application",
                  label: "Business application"
                }
              ]
            },
            {
              key: "product_category.network_services",
              label: "Network services",
              types: [
                {
                  key: "product_type.network_services.internet_connection",
                  label: "Internet connection"
                },
                {
                  key: "product_type.network_services.wan_or_leased_line",
                  label: "WAN or leased line"
                },
                {
                  key: "product_type.network_services.managed_wi_fi",
                  label: "Managed Wi-Fi"
                },
                {
                  key: "product_type.network_services.managed_firewall",
                  label: "Managed firewall"
                },
                {
                  key: "product_type.network_services.vpn_service",
                  label: "VPN service"
                },
                {
                  key: "product_type.network_services.voip_service",
                  label: "VoIP service"
                },
                {
                  key: "product_type.network_services.dns_service",
                  label: "DNS service"
                }
              ]
            },
            {
              key: "product_category.cloud_services",
              label: "Cloud and hosted services",
              types: [
                {
                  key: "product_type.cloud_services.cloud_compute",
                  label: "Cloud compute"
                },
                {
                  key: "product_type.cloud_services.cloud_storage",
                  label: "Cloud storage"
                },
                {
                  key: "product_type.cloud_services.hosted_database",
                  label: "Hosted database"
                },
                {
                  key: "product_type.cloud_services.web_hosting",
                  label: "Web hosting"
                },
                {
                  key: "product_type.cloud_services.email_hosting",
                  label: "Email hosting"
                },
                {
                  key: "product_type.cloud_services.saas_subscription",
                  label: "SaaS subscription"
                },
                {
                  key: "product_type.cloud_services.domain_registration",
                  label: "Domain registration"
                },
                {
                  key: "product_type.cloud_services.certificate_service",
                  label: "Certificate service"
                },
                {
                  key: "product_type.cloud_services.support_contract",
                  label: "Support contract"
                }
              ]
            }
          ]
        }
      ],
      inventoryKinds: [
        {
          key: "inventory_kind.asset",
          label: "Asset"
        },
        {
          key: "inventory_kind.accessory",
          label: "Accessory"
        },
        {
          key: "inventory_kind.component",
          label: "Component"
        },
        {
          key: "inventory_kind.consumable",
          label: "Consumable"
        },
        {
          key: "inventory_kind.license",
          label: "License"
        },
        {
          key: "inventory_kind.service",
          label: "Service"
        }
      ],
      trackingModes: [
        {
          key: "tracking_mode.individual_unit",
          label: "Individual unit"
        },
        {
          key: "tracking_mode.quantity_pool",
          label: "Quantity pool"
        },
        {
          key: "tracking_mode.license_entitlement",
          label: "License entitlement"
        },
        {
          key: "tracking_mode.service_contract",
          label: "Service contract"
        }
      ],
      locationTypes: [
        {
          key: "location_type.campus",
          label: "Campus"
        },
        {
          key: "location_type.building",
          label: "Building"
        },
        {
          key: "location_type.floor",
          label: "Floor"
        },
        {
          key: "location_type.laboratory",
          label: "Laboratory"
        },
        {
          key: "location_type.classroom",
          label: "Classroom"
        },
        {
          key: "location_type.office",
          label: "Office"
        },
        {
          key: "location_type.workshop",
          label: "Workshop"
        },
        {
          key: "location_type.store_room",
          label: "Store room"
        },
        {
          key: "location_type.server_room",
          label: "Server room"
        },
        {
          key: "location_type.data_center",
          label: "Data center"
        },
        {
          key: "location_type.external_location",
          label: "External location"
        }
      ],
      licenseFacets: [
        {
          key: "entitlement_type",
          label: "Entitlement Type",
          options: [
            {
              key: "entitlement_type.application_license",
              label: "Application license"
            },
            {
              key: "entitlement_type.operating_system_license",
              label: "Operating-system license"
            },
            {
              key: "entitlement_type.server_software_license",
              label: "Server-software license"
            },
            {
              key: "entitlement_type.client_access_license_cal",
              label: "Client Access License (CAL)"
            },
            {
              key: "entitlement_type.management_license",
              label: "Management license"
            },
            {
              key: "entitlement_type.add_on_or_feature_license",
              label: "Add-on or feature license"
            },
            {
              key: "entitlement_type.cloud_service_entitlement",
              label: "Cloud-service entitlement"
            }
          ]
        },
        {
          key: "allocation_basis",
          label: "Allocation Basis",
          options: [
            {
              key: "allocation_basis.named_user",
              label: "Named user"
            },
            {
              key: "allocation_basis.device",
              label: "Device"
            },
            {
              key: "allocation_basis.shared_device",
              label: "Shared device"
            },
            {
              key: "allocation_basis.concurrent_user_floating",
              label: "Concurrent user / floating"
            },
            {
              key: "allocation_basis.processor_socket",
              label: "Processor / socket"
            },
            {
              key: "allocation_basis.cpu_core",
              label: "CPU core"
            },
            {
              key: "allocation_basis.server_instance",
              label: "Server instance"
            },
            {
              key: "allocation_basis.virtual_machine_instance",
              label: "Virtual machine / instance"
            },
            {
              key: "allocation_basis.usage_consumption",
              label: "Usage / consumption"
            },
            {
              key: "allocation_basis.site_organization_scope",
              label: "Site / organization scope"
            },
            {
              key: "allocation_basis.other",
              label: "Other"
            },
            {
              key: "allocation_basis.unknown",
              label: "Unknown"
            }
          ]
        },
        {
          key: "commercial_model",
          label: "Commercial Model",
          options: [
            {
              key: "commercial_model.paid",
              label: "Paid"
            },
            {
              key: "commercial_model.free_of_charge",
              label: "Free of charge"
            },
            {
              key: "commercial_model.freemium",
              label: "Freemium"
            },
            {
              key: "commercial_model.trial_evaluation",
              label: "Trial / evaluation"
            },
            {
              key: "commercial_model.donation_grant",
              label: "Donation / grant"
            },
            {
              key: "commercial_model.unknown",
              label: "Unknown"
            }
          ]
        },
        {
          key: "term_type",
          label: "Term Type",
          options: [
            {
              key: "term_type.perpetual",
              label: "Perpetual"
            },
            {
              key: "term_type.subscription",
              label: "Subscription"
            },
            {
              key: "term_type.fixed_term",
              label: "Fixed-term"
            },
            {
              key: "term_type.unknown",
              label: "Unknown"
            }
          ]
        },
        {
          key: "billing_frequency",
          label: "Billing Frequency",
          options: [
            {
              key: "billing_frequency.one_time",
              label: "One-time"
            },
            {
              key: "billing_frequency.monthly",
              label: "Monthly"
            },
            {
              key: "billing_frequency.annual",
              label: "Annual"
            },
            {
              key: "billing_frequency.multi_year",
              label: "Multi-year"
            },
            {
              key: "billing_frequency.usage_based",
              label: "Usage-based"
            },
            {
              key: "billing_frequency.no_charge",
              label: "No charge"
            },
            {
              key: "billing_frequency.other",
              label: "Other"
            },
            {
              key: "billing_frequency.unknown",
              label: "Unknown"
            }
          ]
        },
        {
          key: "plan_scope",
          label: "Plan Scope",
          options: [
            {
              key: "plan_scope.individual",
              label: "Individual"
            },
            {
              key: "plan_scope.team_department",
              label: "Team / department"
            },
            {
              key: "plan_scope.enterprise_organization",
              label: "Enterprise / organization"
            },
            {
              key: "plan_scope.site",
              label: "Site"
            },
            {
              key: "plan_scope.campus_institution",
              label: "Campus / institution"
            },
            {
              key: "plan_scope.other",
              label: "Other"
            },
            {
              key: "plan_scope.unknown",
              label: "Unknown"
            }
          ]
        },
        {
          key: "acquisition_channel",
          label: "Acquisition Channel",
          options: [
            {
              key: "acquisition_channel.retail",
              label: "Retail"
            },
            {
              key: "acquisition_channel.oem_bundled_with_hardware",
              label: "OEM / bundled with hardware"
            },
            {
              key: "acquisition_channel.volume_agreement",
              label: "Volume agreement"
            },
            {
              key: "acquisition_channel.direct_vendor",
              label: "Direct vendor"
            },
            {
              key: "acquisition_channel.reseller_partner",
              label: "Reseller / partner"
            },
            {
              key: "acquisition_channel.marketplace",
              label: "Marketplace"
            },
            {
              key: "acquisition_channel.other",
              label: "Other"
            },
            {
              key: "acquisition_channel.unknown",
              label: "Unknown"
            }
          ]
        },
        {
          key: "program_tags",
          label: "Program Tags",
          options: [
            {
              key: "program_tags.education_academic",
              label: "Education / academic"
            },
            {
              key: "program_tags.student",
              label: "Student"
            },
            {
              key: "program_tags.nonprofit",
              label: "Nonprofit"
            },
            {
              key: "program_tags.government",
              label: "Government"
            },
            {
              key: "program_tags.commercial",
              label: "Commercial"
            },
            {
              key: "program_tags.development_test",
              label: "Development / test"
            },
            {
              key: "program_tags.not_for_resale",
              label: "Not for resale"
            }
          ]
        },
        {
          key: "license_family",
          label: "License Family",
          options: [
            {
              key: "license_family.proprietary",
              label: "Proprietary"
            },
            {
              key: "license_family.open_source",
              label: "Open source"
            },
            {
              key: "license_family.source_available",
              label: "Source available"
            },
            {
              key: "license_family.public_domain_dedication",
              label: "Public domain / dedication"
            },
            {
              key: "license_family.other",
              label: "Other"
            },
            {
              key: "license_family.unknown",
              label: "Unknown"
            }
          ]
        },
        {
          key: "lifecycle_status",
          label: "Lifecycle Status",
          options: [
            {
              key: "lifecycle_status.draft",
              label: "Draft"
            },
            {
              key: "lifecycle_status.active",
              label: "Active"
            },
            {
              key: "lifecycle_status.expired",
              label: "Expired"
            },
            {
              key: "lifecycle_status.suspended",
              label: "Suspended"
            },
            {
              key: "lifecycle_status.cancelled",
              label: "Cancelled"
            },
            {
              key: "lifecycle_status.retired",
              label: "Retired"
            }
          ]
        }
      ],
      assessmentFields: [
        {
          key: "functional_condition",
          label: "Condition",
          selection: "single",
          storedOn: "asset_assessment",
          description: "Whether the equipment performs its intended functions at the time of assessment.",
          options: [
            {
              key: "functional_condition.working",
              label: "Working",
              description: "All tested essential functions operate as expected; record the test scope."
            },
            {
              key: "functional_condition.not_working",
              label: "Not Working",
              description: "The equipment cannot perform its essential intended function."
            },
            {
              key: "functional_condition.partially_working",
              label: "Partially Working",
              description: "Some functions work, but one or more functions consistently fail or are unavailable."
            },
            {
              key: "functional_condition.intermittent",
              label: "Intermittent",
              description: "Operation or faults vary over time; record symptoms and circumstances."
            },
            {
              key: "functional_condition.untested",
              label: "Untested",
              description: "No functional test has been performed for this assessment."
            },
            {
              key: "functional_condition.unknown",
              label: "Unknown",
              description: "The available evidence is insufficient to determine functionality; this is distinct from a confirmed absence of testing."
            }
          ]
        },
        {
          key: "required_actions",
          label: "Actions",
          selection: "multiple",
          storedOn: "asset_assessment",
          description: "Work identified as necessary. Actions describe required work, not whether that work has been completed.",
          options: [
            {
              key: "required_actions.no_action_needed",
              label: "No Action Needed",
              description: "The assessment explicitly concludes that no follow-up work is required."
            },
            {
              key: "required_actions.needs_repair",
              label: "Needs Repair",
              description: "Diagnose or correct a fault affecting the existing equipment."
            },
            {
              key: "required_actions.needs_testing",
              label: "Needs Testing",
              description: "Perform functional tests to verify behavior or a suspected fault."
            },
            {
              key: "required_actions.needs_inspection",
              label: "Needs Inspection",
              description: "Examine the equipment, identity, completeness, installation, or visible condition."
            },
            {
              key: "required_actions.needs_maintenance",
              label: "Needs Maintenance",
              description: "Perform preventive or scheduled servicing."
            },
            {
              key: "required_actions.needs_cleaning",
              label: "Needs Cleaning",
              description: "Clean the equipment using the appropriate procedure."
            },
            {
              key: "required_actions.needs_replacement",
              label: "Needs Replacement",
              description: "Replace the complete equipment unit."
            },
            {
              key: "required_actions.needs_upgrade",
              label: "Needs Upgrade",
              description: "Improve capability, capacity, or supported configuration."
            },
            {
              key: "required_actions.needs_configuration",
              label: "Needs Configuration",
              description: "Change settings, provisioning, installation, or setup."
            },
            {
              key: "required_actions.missing_parts",
              label: "Missing Parts",
              description: "Identify and source parts absent from the equipment. Preserve this supplied label; it describes a finding as well as follow-up work."
            },
            {
              key: "required_actions.needs_parts_replacement",
              label: "Needs Parts Replacement",
              description: "Replace specific components rather than the complete equipment unit."
            },
            {
              key: "required_actions.needs_disposal",
              label: "Needs Disposal",
              description: "Initiate the disposal workflow; this label does not record completed disposal."
            }
          ]
        },
        {
          key: "physical_condition",
          label: "Physical Condition",
          selection: "single",
          storedOn: "asset_assessment",
          description: "The observed physical state. This does not determine functionality.",
          options: [
            {
              key: "physical_condition.excellent",
              label: "Excellent",
              description: "No significant visible wear or damage within the recorded inspection scope."
            },
            {
              key: "physical_condition.good",
              label: "Good",
              description: "Minor wear with no notable physical damage."
            },
            {
              key: "physical_condition.fair",
              label: "Fair",
              description: "Noticeable wear or cosmetic deterioration."
            },
            {
              key: "physical_condition.poor",
              label: "Poor",
              description: "Substantial wear or deterioration; record the affected areas."
            },
            {
              key: "physical_condition.damaged",
              label: "Damaged",
              description: "Specific visible physical damage is present; describe it."
            },
            {
              key: "physical_condition.severely_damaged",
              label: "Severely Damaged",
              description: "Extensive or major physical damage is present."
            },
            {
              key: "physical_condition.incomplete",
              label: "Incomplete",
              description: "Expected integral parts are absent; list what is missing."
            },
            {
              key: "physical_condition.beyond_repair",
              label: "Beyond Repair",
              description: "A qualified assessment concludes restoration is not feasible under recorded technical or economic criteria; require supporting evidence."
            }
          ]
        },
        {
          key: "issue_types",
          label: "Issue Type",
          selection: "multiple",
          storedOn: "asset_assessment",
          description: "Observed or diagnosed problem classifications. Store suspected versus confirmed evidence separately.",
          options: [
            {
              key: "issue_types.no_issue",
              label: "No Issue",
              description: "No issue was found within the recorded assessment scope."
            },
            {
              key: "issue_types.hardware_issue",
              label: "Hardware Issue",
              description: "A general hardware fault that has not been classified more precisely."
            },
            {
              key: "issue_types.software_issue",
              label: "Software Issue",
              description: "Application, operating-system, driver, or software behavior problem."
            },
            {
              key: "issue_types.power_issue",
              label: "Power Issue",
              description: "Power supply, charging path, connection, or startup power problem."
            },
            {
              key: "issue_types.battery_issue",
              label: "Battery Issue",
              description: "Battery capacity, charging, condition, or operation problem."
            },
            {
              key: "issue_types.display_issue",
              label: "Display Issue",
              description: "Screen, image output, backlight, or display connection problem."
            },
            {
              key: "issue_types.storage_issue",
              label: "Storage Issue",
              description: "Drive, storage access, storage capacity, or storage reliability problem."
            },
            {
              key: "issue_types.ram_issue",
              label: "RAM Issue",
              description: "Memory detection, capacity, compatibility, or reliability problem."
            },
            {
              key: "issue_types.network_issue",
              label: "Network Issue",
              description: "Network connectivity, throughput, addressing, or communication problem."
            },
            {
              key: "issue_types.performance_issue",
              label: "Performance Issue",
              description: "Unexpected slowness, responsiveness, or resource bottleneck."
            },
            {
              key: "issue_types.overheating",
              label: "Overheating",
              description: "Observed or measured excessive temperature; record symptoms or readings."
            },
            {
              key: "issue_types.physical_damage",
              label: "Physical Damage",
              description: "Damage to casing, connectors, structure, or physical components."
            },
            {
              key: "issue_types.missing_accessories",
              label: "Missing Accessories",
              description: "Expected accompanying items such as an adapter, mouse, or remote are absent."
            },
            {
              key: "issue_types.unknown_issue",
              label: "Unknown Issue",
              description: "A problem is observed but its type has not yet been identified."
            }
          ]
        },
        {
          key: "priority",
          label: "Priority",
          selection: "single",
          storedOn: "work_order",
          description: "Urgency of a specific issue or work order, based on impact and time sensitivity.",
          options: [
            {
              key: "priority.critical",
              label: "Critical",
              description: "Immediate attention under the organization's rules, such as a serious hazard or widespread essential-service interruption."
            },
            {
              key: "priority.high",
              label: "High",
              description: "Significant operational impact requiring prompt attention."
            },
            {
              key: "priority.medium",
              label: "Medium",
              description: "Moderate impact; service remains possible or a practical workaround exists."
            },
            {
              key: "priority.low",
              label: "Low",
              description: "Minor impact or routine planned improvement."
            }
          ]
        },
        {
          key: "work_status",
          label: "Status",
          selection: "single",
          storedOn: "work_order",
          description: "Progress of an issue or work order. This is not the asset lifecycle, condition, or availability.",
          options: [
            {
              key: "work_status.pending",
              label: "Pending",
              description: "Work has been recorded but has not started."
            },
            {
              key: "work_status.in_progress",
              label: "In Progress",
              description: "Assigned work is actively being performed."
            },
            {
              key: "work_status.waiting_for_parts",
              label: "Waiting for Parts",
              description: "Work is blocked by required parts; record the dependency."
            },
            {
              key: "work_status.waiting_for_approval",
              label: "Waiting for Approval",
              description: "Work is blocked by a specific approval; record the approver or approval reference."
            },
            {
              key: "work_status.under_testing",
              label: "Under Testing",
              description: "Verification or functional testing is underway."
            },
            {
              key: "work_status.completed",
              label: "Completed",
              description: "The work order's defined scope is finished and its outcome is recorded; the asset may still have unresolved issues."
            },
            {
              key: "work_status.on_hold",
              label: "On Hold",
              description: "Work is deliberately paused for another recorded reason."
            },
            {
              key: "work_status.cancelled",
              label: "Cancelled",
              description: "The work was stopped or withdrawn without being completed; record the reason."
            }
          ]
        },
        {
          key: "availability",
          label: "Availability",
          selection: "single",
          storedOn: "asset",
          description: "A user-facing summary of the asset's operational availability. Validate it against separate custody, location, service, and lifecycle records.",
          options: [
            {
              key: "availability.available",
              label: "Available",
              description: "Eligible for issue or use, with no assignment, reservation, or service restriction preventing it."
            },
            {
              key: "availability.in_use",
              label: "In Use",
              description: "Currently assigned, checked out, or actively used; this does not prove it is working."
            },
            {
              key: "availability.limited_use",
              label: "Limited Use",
              description: "Use is permitted with recorded restrictions; this does not prove an unassigned item is available for checkout."
            },
            {
              key: "availability.out_of_service",
              label: "Out of Service",
              description: "Unavailable for normal use because of a fault, restriction, or withdrawal from service."
            },
            {
              key: "availability.under_maintenance",
              label: "Under Maintenance",
              description: "Unavailable for normal use while maintenance is being performed."
            },
            {
              key: "availability.in_storage",
              label: "In Storage",
              description: "Held in storage; store readiness and checkout eligibility separately."
            },
            {
              key: "availability.missing",
              label: "Missing",
              description: "Expected equipment cannot be located; preserve last-known location and custodian."
            },
            {
              key: "availability.disposed",
              label: "Disposed",
              description: "A completed, authorized disposal transaction exists; historical records remain retained."
            }
          ]
        },
        {
          key: "recommendation",
          label: "Recommendation",
          selection: "single",
          storedOn: "asset_assessment",
          description: "The assessor's primary proposed next step. It is advice until approved and executed, not proof of an action.",
          options: [
            {
              key: "recommendation.keep_in_use",
              label: "Keep in Use",
              description: "Continue normal use based on the current assessment."
            },
            {
              key: "recommendation.monitor",
              label: "Monitor",
              description: "Continue observation with a follow-up date and defined symptoms or measures to watch."
            },
            {
              key: "recommendation.repair",
              label: "Repair",
              description: "Restore the existing equipment through repair."
            },
            {
              key: "recommendation.replace_parts",
              label: "Replace Parts",
              description: "Replace specified components while retaining the equipment unit."
            },
            {
              key: "recommendation.upgrade",
              label: "Upgrade",
              description: "Improve the equipment's capability or supported configuration."
            },
            {
              key: "recommendation.replace_equipment",
              label: "Replace Equipment",
              description: "Procure or deploy a replacement equipment unit."
            },
            {
              key: "recommendation.keep_as_spare",
              label: "Keep as Spare",
              description: "Retain for backup use and record its readiness."
            },
            {
              key: "recommendation.salvage_for_parts",
              label: "Salvage for Parts",
              description: "Propose controlled recovery of reusable components; execution requires component and inventory transactions."
            },
            {
              key: "recommendation.dispose_e_waste",
              label: "Dispose / E-Waste",
              description: "Propose disposal through the applicable workflow; do not mark disposed automatically."
            },
            {
              key: "recommendation.further_assessment",
              label: "Further Assessment Needed",
              description: "Obtain additional inspection, testing, or specialist input before a decision."
            }
          ]
        }
      ]
    };
  }
});

// lib/db/seed/reference.ts
function referenceRows() {
  const fields = Object.entries(FIELD_LABELS).map(([key, label]) => ({ key, label, description: null, selection: null, storedOn: null }));
  const options = [];
  const flat = (field, list) => list.forEach((option, sort) => options.push({ field, key: option.key, label: option.label, description: option.description ?? null, parentKey: null, sort }));
  reference_default.productGroups.forEach((group, g) => {
    options.push({ field: "product_group", key: group.key, label: group.label, description: null, parentKey: null, sort: g });
    group.categories.forEach((category, c) => {
      options.push({ field: "product_category", key: category.key, label: category.label, description: null, parentKey: group.key, sort: c });
      category.types.forEach((type, t) => options.push({ field: "product_type", key: type.key, label: type.label, description: null, parentKey: category.key, sort: t }));
    });
  });
  flat("inventory_kind", reference_default.inventoryKinds);
  flat("tracking_mode", reference_default.trackingModes);
  flat("location_type", reference_default.locationTypes);
  for (const facet of reference_default.licenseFacets) {
    fields.push({ key: `license.${facet.key}`, label: `Licence: ${facet.label}`, description: null, selection: facet.key === "program_tags" ? "multiple" : "single", storedOn: "license" });
    flat(`license.${facet.key}`, facet.options);
  }
  for (const field of reference_default.assessmentFields) {
    fields.push({ key: field.key, label: field.label, description: field.description, selection: field.selection, storedOn: field.storedOn });
    flat(field.key, field.options);
  }
  return { fields, options };
}
async function seedReferenceData(pool) {
  const { fields, options } = referenceRows();
  const client = await pool.connect();
  let added = 0;
  try {
    await client.query("begin");
    for (const [sort, field] of fields.entries()) {
      await client.query(
        "insert into ref_fields (key, label, description, selection, stored_on, sort_order) values ($1, $2, $3, $4, $5, $6) on conflict (key) do nothing",
        [field.key, field.label, field.description, field.selection, field.storedOn, sort]
      );
    }
    for (const option of options) {
      const result = await client.query(
        `insert into ref_options (field, seed_key, label, description, parent_id, sort_order)
         values ($1, $2, $3, $4, (select id from ref_options where seed_key = $5), $6) on conflict (seed_key) do nothing`,
        [option.field, option.key, option.label, option.description, option.parentKey, option.sort]
      );
      added += result.rowCount ?? 0;
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return { added };
}
var FIELD_LABELS;
var init_reference2 = __esm({
  "lib/db/seed/reference.ts"() {
    "use strict";
    init_reference();
    FIELD_LABELS = {
      product_group: "Product groups",
      product_category: "Categories",
      product_type: "Product types",
      inventory_kind: "Inventory kinds",
      tracking_mode: "Tracking modes",
      location_type: "Location types"
    };
  }
});

// hosting/database.ts
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync as existsSync2, mkdirSync as mkdirSync2, readdirSync, rmSync, writeFileSync as writeFileSync2 } from "node:fs";
import path2 from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
function initCluster(secrets, root) {
  const where = paths(root);
  if (existsSync2(path2.join(where.pgdata, "PG_VERSION"))) return false;
  mkdirSync2(where.pgdata, { recursive: true });
  if (readdirSync(where.pgdata).length > 0) throw new Error(`The database folder ${where.pgdata} holds files but is not a complete database, probably from a set-up that was interrupted. If this host has never held records, delete that folder (as an administrator) and run set-up again.`);
  const pwFile = path2.join(where.bootstrapDir, "pw.tmp");
  mkdirSync2(path2.dirname(pwFile), { recursive: true });
  writeFileSync2(pwFile, secrets.superPassword);
  try {
    try {
      execFileSync(bin("initdb"), ["-D", where.pgdata, "-U", "postgres", "-A", "scram-sha-256", "--pwfile", pwFile, "-E", "UTF8", "--locale=C"], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", windowsHide: true });
    } catch (error) {
      const said = `${error.stderr ?? ""}`.trim().split(/\r?\n/).slice(-3).join(" ");
      throw new Error(`The database could not be created. PostgreSQL said: ${said || error.message.split("\n")[0]}`);
    }
  } finally {
    rmSync(pwFile, { force: true });
  }
  return true;
}
function startServer(config, root) {
  const where = paths(root);
  mkdirSync2(where.logs, { recursive: true });
  if (isRunning(root)) return false;
  execFileSync(bin("pg_ctl"), ["start", "-D", where.pgdata, "-w", "-l", path2.join(where.logs, "database-setup.log"), "-o", serverOptions(config).join(" ")], { stdio: "ignore", windowsHide: true });
  return true;
}
function stopServer(root) {
  if (isRunning(root)) execFileSync(bin("pg_ctl"), ["stop", "-D", paths(root).pgdata, "-m", "fast", "-w"], { stdio: "ignore", windowsHide: true });
}
async function ensureRoles(config, secrets) {
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  try {
    for (const [role, password] of [[OWNER_ROLE, secrets.ownerPassword], [APP_ROLE, secrets.appPassword]]) {
      const exists = await admin.query("select 1 from pg_roles where rolname = $1", [role]);
      if (exists.rowCount === 0) await admin.query(`create role ${role} login password '${password}' nosuperuser nocreatedb nocreaterole`);
    }
  } finally {
    await admin.end();
  }
}
async function prepareDatabase(config, secrets) {
  if (!/^[a-z][a-z0-9_]{0,50}$/.test(config.database)) throw new Error("Unsafe database name.");
  await ensureRoles(config, secrets);
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  try {
    const exists = await admin.query("select 1 from pg_database where datname = $1", [config.database]);
    if (exists.rowCount === 0) {
      await admin.query(`create database ${config.database} owner ${OWNER_ROLE}`);
      await admin.query(`revoke all on database ${config.database} from public`);
      await admin.query(`grant connect on database ${config.database} to ${APP_ROLE}`);
    }
  } finally {
    await admin.end();
  }
  const owner = new pg.Pool({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config), max: 1 });
  try {
    await migrate(drizzle(owner), { migrationsFolder: programs().migrations });
    await seedReferenceData(owner);
  } finally {
    await owner.end();
  }
}
var OWNER_ROLE, APP_ROLE, bin, databaseUrl, serverOptions, isRunning;
var init_database = __esm({
  "hosting/database.ts"() {
    "use strict";
    init_reference2();
    init_config();
    OWNER_ROLE = "labreport_owner";
    APP_ROLE = "labreport_app";
    bin = (name) => path2.join(programs().pgBin, `${name}.exe`);
    databaseUrl = (role, password, config, database = config.database) => `postgres://${role}:${encodeURIComponent(password)}@127.0.0.1:${config.ports.database}/${database}`;
    serverOptions = (config) => ["-p", String(config.ports.database), "-c", "listen_addresses=127.0.0.1", "-c", "max_connections=60", "-c", "logging_collector=off"];
    isRunning = (root) => spawnSync(bin("pg_ctl"), ["status", "-D", paths(root).pgdata], { stdio: "ignore", windowsHide: true }).status === 0;
  }
});

// hosting/backup.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, cpSync, createReadStream, existsSync as existsSync3, mkdirSync as mkdirSync3, openSync, readdirSync as readdirSync2, readFileSync as readFileSync2, renameSync as renameSync2, rmSync as rmSync2, statSync, writeFileSync as writeFileSync3 } from "node:fs";
import path3 from "node:path";
import pg2 from "pg";
function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
}
function listFiles(folder) {
  if (!existsSync3(folder)) return [];
  const found = [];
  for (const entry of readdirSync2(folder, { withFileTypes: true, recursive: true })) {
    if (entry.isSymbolicLink()) throw new Error("The uploaded files contain a link, which is not backed up or restored.");
    if (entry.isFile()) found.push(path3.relative(folder, path3.join(entry.parentPath, entry.name)).split(path3.sep).join("/"));
  }
  return found.sort();
}
function insideFiles(folder, relative) {
  if (!relative || path3.isAbsolute(relative) || relative.includes("\\") || relative.split("/").some((part) => part === ".." || part === "." || part === "")) throw new Error("The backup's list of files names a path outside the backup.");
  const base = path3.resolve(folder, "files");
  const full = path3.resolve(base, relative);
  if (!full.startsWith(base + path3.sep)) throw new Error("The backup's list of files names a path outside the backup.");
  return full;
}
function maintenanceLock(root, what, handedOver) {
  const file = paths(root).lock;
  mkdirSync3(path3.dirname(file), { recursive: true });
  if (handedOver) {
    let token;
    try {
      token = JSON.parse(readFileSync2(file, "utf8")).token;
    } catch {
      token = void 0;
    }
    if (token !== handedOver) throw new Error("The maintenance lock is not the one this update was given. Nothing was changed.");
    return () => void 0;
  }
  let handle;
  try {
    handle = openSync(file, "wx");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let holder = "";
    try {
      holder = JSON.parse(readFileSync2(file, "utf8")).what ?? "";
    } catch {
    }
    throw new Error(`Another maintenance task is running on this host${holder ? ` (${holder})` : ""}. Wait for it to finish. If you are sure none is running (it was interrupted), delete ${file} and try again.`);
  }
  try {
    writeFileSync3(handle, JSON.stringify({ pid: process.pid, what, since: (/* @__PURE__ */ new Date()).toISOString() }));
  } catch (error) {
    closeSync(handle);
    rmSync2(file, { force: true });
    throw error;
  }
  closeSync(handle);
  return () => rmSync2(file, { force: true });
}
async function backup(config, secrets, root, target) {
  const where = paths(root);
  const release = maintenanceLock(root, "a backup");
  let partial = null;
  try {
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
    const folder = path3.resolve(target ?? path3.join(where.backups, `${stamp}-${randomBytes(4).toString("hex")}`));
    if (existsSync3(folder)) throw new Error(`${folder} already exists. A backup is always made in a new folder, so an earlier backup is never written over.`);
    mkdirSync3(path3.dirname(folder), { recursive: true });
    const candidate = `${folder}.partial`;
    mkdirSync3(candidate);
    partial = candidate;
    const dump = path3.join(partial, "database.dump");
    execFileSync2(bin2("pg_dump"), ["-h", "127.0.0.1", "-p", String(config.ports.database), "-U", OWNER_ROLE, "-d", config.database, "-F", "c", "-f", dump], { env: { ...process.env, PGPASSWORD: secrets.ownerPassword }, stdio: "ignore", windowsHide: true });
    if (existsSync3(where.files)) cpSync(where.files, path3.join(partial, "files"), { recursive: true, errorOnExist: true, force: false });
    const entries = [];
    for (const relative of listFiles(path3.join(partial, "files"))) {
      const full = path3.join(partial, "files", relative);
      entries.push({ path: relative, bytes: statSync(full).size, sha256: await sha256(full) });
    }
    const owner = new pg2.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config) });
    await owner.connect();
    let migrations;
    try {
      migrations = Number((await owner.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n);
    } finally {
      await owner.end();
    }
    const manifest = {
      version: 2,
      madeAt: (/* @__PURE__ */ new Date()).toISOString(),
      database: config.database,
      dump: { file: "database.dump", bytes: statSync(dump).size, sha256: await sha256(dump) },
      files: { count: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0), entries },
      migrations
    };
    writeJson(path3.join(partial, "manifest.json"), manifest);
    await verifyBackup(partial);
    renameSync2(partial, folder);
    partial = null;
    return { folder, manifest };
  } finally {
    try {
      if (partial) rmSync2(partial, { recursive: true, force: true });
    } finally {
      release();
    }
  }
}
async function verifyBackup(folder) {
  const manifestFile = path3.join(folder, "manifest.json");
  if (!existsSync3(manifestFile)) throw new Error("This folder is not a backup: it has no manifest.");
  const manifest = JSON.parse(readFileSync2(manifestFile, "utf8"));
  if (manifest.version !== 2 || !Array.isArray(manifest.files?.entries)) throw new Error("This backup was made by an earlier version and does not list its files one by one, so it cannot be checked. It has not been restored.");
  const dump = path3.join(folder, "database.dump");
  if (manifest.dump.file !== "database.dump" || !existsSync3(dump) || statSync(dump).size !== manifest.dump.bytes || await sha256(dump) !== manifest.dump.sha256) throw new Error("The backup's database file is missing or is not the one that was backed up.");
  for (const entry of manifest.files.entries) {
    const full = insideFiles(folder, entry.path);
    if (!existsSync3(full) || statSync(full).size !== entry.bytes || await sha256(full) !== entry.sha256) throw new Error(`A backed-up file is missing or damaged: ${entry.path}.`);
  }
  const present = listFiles(path3.join(folder, "files"));
  if (present.length !== manifest.files.entries.length) throw new Error("The backup holds files that its manifest does not list.");
  return manifest;
}
async function restore(folder, config, secrets, root, hooks = {}) {
  const where = paths(root);
  const release = maintenanceLock(root, "a restore");
  const unique = randomBytes(8).toString("hex");
  const staging = `am_restore_${unique}`;
  const stagedFiles = `${where.files}.restoring-${unique}`;
  let createdDatabase = false;
  let createdFiles = false;
  const admin = new pg2.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  let connected = false;
  let promotedDatabase = false;
  try {
    const manifest = await verifyBackup(folder);
    await admin.connect();
    connected = true;
    const exists = await admin.query("select 1 from pg_database where datname = $1", [config.database]);
    if (exists.rowCount) throw new Error('This host already has a database. A backup is only restored into a new host that has none: set one up with "init --for-restore" and restore into that. Nothing here was changed.');
    if (listFiles(where.files).length > 0) throw new Error("This host already has uploaded files. A backup is only restored into a new host that has none. Nothing here was changed.");
    await admin.query(`create database ${staging} owner ${OWNER_ROLE}`);
    createdDatabase = true;
    await admin.query(`revoke all on database ${staging} from public`);
    execFileSync2(bin2("pg_restore"), ["-h", "127.0.0.1", "-p", String(config.ports.database), "-U", OWNER_ROLE, "-d", staging, "--single-transaction", "--no-owner", "--exit-on-error", path3.join(folder, "database.dump")], { env: { ...process.env, PGPASSWORD: secrets.ownerPassword }, stdio: "ignore", windowsHide: true });
    hooks.afterDatabase?.();
    mkdirSync3(stagedFiles);
    createdFiles = true;
    if (existsSync3(path3.join(folder, "files"))) cpSync(path3.join(folder, "files"), stagedFiles, { recursive: true, errorOnExist: true, force: false });
    for (const entry of manifest.files.entries) {
      const full = path3.join(stagedFiles, ...entry.path.split("/"));
      if (!existsSync3(full) || statSync(full).size !== entry.bytes || await sha256(full) !== entry.sha256) throw new Error(`A file was not copied intact: ${entry.path}.`);
    }
    const staged = new pg2.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config, staging) });
    await staged.connect();
    try {
      const applied = Number((await staged.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n);
      if (applied !== manifest.migrations) throw new Error("The restored database is not at the version the backup says it was.");
      const referenced = (await staged.query("select sha256, size from files")).rows;
      for (const file of referenced) {
        const full = path3.join(stagedFiles, file.sha256.slice(0, 2), file.sha256);
        if (!existsSync3(full) || statSync(full).size !== file.size || await sha256(full) !== file.sha256) throw new Error("The backup's database refers to an uploaded file that is not in the backup, or is damaged there. The backup is not complete, so it was not restored.");
      }
    } finally {
      await staged.end();
    }
    await admin.query(`alter database ${staging} rename to ${config.database}`);
    promotedDatabase = true;
    await admin.query(`grant connect on database ${config.database} to ${APP_ROLE}`);
    rmSync2(where.files, { recursive: true, force: true });
    renameSync2(stagedFiles, where.files);
    return manifest;
  } catch (error) {
    if (connected && createdDatabase && !promotedDatabase) await admin.query(`drop database ${staging} with (force)`).catch(() => void 0);
    if (createdFiles && !promotedDatabase) {
      try {
        rmSync2(stagedFiles, { recursive: true, force: true });
      } catch {
      }
    }
    if (promotedDatabase) throw new Error(`The database was restored, but its uploaded files could not be put in place (${error.message}). They are intact in ${stagedFiles}: move that folder to ${where.files} before starting the application.`);
    throw error;
  } finally {
    if (connected) await admin.end().catch(() => void 0);
    release();
  }
}
var bin2;
var init_backup = __esm({
  "hosting/backup.ts"() {
    "use strict";
    init_config();
    init_database();
    bin2 = (name) => path3.join(programs().pgBin, `${name}.exe`);
  }
});

// hosting/secrets.ts
import { execFileSync as execFileSync3 } from "node:child_process";
import { randomBytes as randomBytes2 } from "node:crypto";
import { existsSync as existsSync4, mkdirSync as mkdirSync4, readFileSync as readFileSync3, writeFileSync as writeFileSync4 } from "node:fs";
import path4 from "node:path";
function seal(file, value) {
  mkdirSync4(path4.dirname(file), { recursive: true });
  writeFileSync4(file, Buffer.from(powershell(PROTECT, Buffer.from(JSON.stringify(value), "utf8").toString("base64")), "base64"), { flag: "wx" });
}
function open(file, what) {
  if (!existsSync4(file)) throw new Error(`This host has not been set up: ${what} are missing.`);
  return JSON.parse(Buffer.from(powershell(UNPROTECT, readFileSync3(file).toString("base64")), "base64").toString("utf8"));
}
function createSecrets(root) {
  const where = paths(root);
  if (existsSync4(where.adminSecrets) !== existsSync4(where.appSecrets)) throw new Error("Only one of this host's two credential files is present. Restore the data folder from a backup; a new one is not made, because the database would no longer accept it.");
  if (existsSync4(where.adminSecrets)) return false;
  seal(where.adminSecrets, { superPassword: newSecret(), ownerPassword: newSecret() });
  seal(where.appSecrets, { appPassword: newSecret() });
  return true;
}
var powershell, PROTECT, UNPROTECT, newSecret, loadAdminSecrets, loadAppSecrets;
var init_secrets = __esm({
  "hosting/secrets.ts"() {
    "use strict";
    init_config();
    powershell = (script, input) => execFileSync3("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { input, encoding: "utf8", windowsHide: true, maxBuffer: 1024 * 1024 }).trim();
    PROTECT = `Add-Type -AssemblyName System.Security; $plain=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($plain, [Text.Encoding]::UTF8.GetBytes('AssetManagement.v1'), 'LocalMachine'))`;
    UNPROTECT = `Add-Type -AssemblyName System.Security; $sealed=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($sealed, [Text.Encoding]::UTF8.GetBytes('AssetManagement.v1'), 'LocalMachine'))`;
    newSecret = () => randomBytes2(24).toString("base64url");
    loadAdminSecrets = (root) => open(paths(root).adminSecrets, "its administrative credentials");
    loadAppSecrets = (root) => open(paths(root).appSecrets, "the application's credentials");
  }
});

// hosting/readiness.ts
import pg3 from "pg";
async function appReady(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${QUESTION}`, { redirect: "manual", signal: AbortSignal.timeout(8e3) });
    return answered(response.status, await response.text());
  } catch {
    return false;
  }
}
var QUESTION, answered;
var init_readiness = __esm({
  "hosting/readiness.ts"() {
    "use strict";
    init_database();
    QUESTION = "/api/setup";
    answered = (status, body) => {
      if (status !== 200) return false;
      try {
        return typeof JSON.parse(body).needsSetup === "boolean";
      } catch {
        return false;
      }
    };
  }
});

// hosting/standalone.ts
var standalone_exports = {};
__export(standalone_exports, {
  clearLeftoverLock: () => clearLeftoverLock,
  prepare: () => prepare,
  runStandalone: () => runStandalone,
  standaloneBackup: () => standaloneBackup,
  standaloneRestore: () => standaloneRestore,
  useStandaloneFolder: () => useStandaloneFolder
});
import { existsSync as existsSync5, mkdirSync as mkdirSync5, readFileSync as readFileSync4, renameSync as renameSync3, rmSync as rmSync3 } from "node:fs";
import net from "node:net";
import os2 from "node:os";
import path5 from "node:path";
import pg4 from "pg";
function useStandaloneFolder() {
  process.env.AM_DATA_DIR ??= path5.join(process.env.LOCALAPPDATA ?? path5.join(os2.homedir(), "AppData", "Local"), "AssetManagement");
  mkdirSync5(process.env.AM_DATA_DIR, { recursive: true });
  return process.env.AM_DATA_DIR;
}
function clearLeftoverLock() {
  const file = paths().lock;
  if (!existsSync5(file)) return;
  let owner = null;
  try {
    owner = Number(JSON.parse(readFileSync4(file, "utf8")).pid) || null;
  } catch {
    owner = null;
  }
  if (owner) {
    try {
      process.kill(owner, 0);
      return;
    } catch (error) {
      if (error.code === "EPERM") return;
    }
  }
  rmSync3(file, { force: true });
}
async function prepare() {
  useStandaloneFolder();
  clearLeftoverLock();
  if (existsSync5(path5.join(paths().pgdata, "PG_VERSION")) && isRunning()) stopServer();
  const existing = readConfig();
  const keep = async (port) => port && await isFree(port) ? port : freePort();
  const ports = { ...DEFAULT_PORTS, database: await keep(existing?.name === "standalone" ? existing.ports.database : void 0), app: await keep(existing?.name === "standalone" ? existing.ports.app : void 0) };
  if (existing) writeConfig({ ...existing, ports: { ...existing.ports, ...ports }, discovery: false });
  const { config } = await init({ name: "standalone", ports });
  return config;
}
async function runStandalone() {
  const say = (line) => process.stdout.write(`${line}
`);
  say("STATUS Preparing the records");
  const config = await prepare();
  say("STATUS Starting the database");
  startServer(config);
  say("STATUS Starting Asset Management");
  const app = runApp(config);
  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    app.kill();
    try {
      stopServer();
    } finally {
      process.exit(code);
    }
  };
  app.on("exit", () => {
    if (!stopping) {
      say("FAILED The application stopped by itself. See the log in the data folder.");
      stop(1);
    }
  });
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (text) => {
    if (text.split(/\r?\n/).some((line) => line.trim() === "stop")) stop();
  });
  process.stdin.on("end", () => stop());
  process.on("SIGINT", () => stop());
  process.on("SIGTERM", () => stop());
  const end = Date.now() + 18e4;
  while (!await appReady(config.ports.app)) {
    if (stopping) return;
    if (Date.now() > end) {
      say("FAILED Asset Management did not start within three minutes.");
      return stop(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  say(`READY http://127.0.0.1:${config.ports.app}`);
}
async function standaloneBackup(folder) {
  const config = need();
  if (!isRunning()) throw new Error("Open Asset Management first: a backup is taken while it is running.");
  return backup(config, loadAdminSecrets(), void 0, folder);
}
async function standaloneRestore(folder) {
  const config = need();
  await verifyBackup(folder);
  if (isRunning()) throw new Error("Close Asset Management first: a backup is restored while it is closed.");
  const secrets = loadAdminSecrets();
  const where = paths();
  const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const asideDatabase = `${config.database}_before_${stamp}`;
  const asideFiles = `${where.files}.before-${stamp}`;
  const admin = async (work) => {
    const client = new pg4.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  };
  startServer(config);
  let movedDatabase = false;
  let movedFiles = false;
  try {
    movedDatabase = await admin(async (client) => {
      if ((await client.query("select 1 from pg_database where datname = $1", [config.database])).rowCount === 0) return false;
      await client.query(`alter database "${config.database}" rename to "${asideDatabase}"`);
      return true;
    });
    if (existsSync5(where.files)) {
      renameSync3(where.files, asideFiles);
      movedFiles = true;
    }
    const manifest = await restore(folder, config, secrets);
    return { madeAt: manifest.madeAt, keptDatabase: movedDatabase ? asideDatabase : null, keptFiles: movedFiles ? asideFiles : null };
  } catch (error) {
    await admin(async (client) => {
      if (!movedDatabase) return;
      await client.query(`drop database if exists "${config.database}"`);
      await client.query(`alter database "${asideDatabase}" rename to "${config.database}"`);
    }).catch(() => void 0);
    if (movedFiles && !existsSync5(where.files)) renameSync3(asideFiles, where.files);
    throw error;
  } finally {
    stopServer();
  }
}
var freePort, isFree, need;
var init_standalone = __esm({
  "hosting/standalone.ts"() {
    "use strict";
    init_backup();
    init_cli();
    init_config();
    init_database();
    init_readiness();
    init_secrets();
    freePort = () => new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
      });
    });
    isFree = (port) => new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    });
    need = () => {
      useStandaloneFolder();
      const config = readConfig();
      if (!config) throw new Error("Asset Management has not been started on this computer yet, so there is nothing here.");
      return config;
    };
  }
});

// hosting/cli.ts
import { spawn } from "node:child_process";
import { randomBytes as randomBytes3 } from "node:crypto";
import { mkdirSync as mkdirSync6, rmSync as rmSync4 } from "node:fs";
import path6 from "node:path";
async function init(options = {}) {
  const where = paths();
  requireRealFolder(where.root);
  mkdirSync6(where.secretsDir, { recursive: true });
  const release = maintenanceLock(void 0, "set-up");
  try {
    for (const folder of [where.configDir, where.stateDir, where.pgdata, where.files, where.backups, where.logs]) mkdirSync6(folder, { recursive: true });
    let config = readConfig();
    if (!config) {
      config = { hostId: randomBytes3(3).toString("hex"), name: tidyHostName(options.name ?? "assets"), advertisedName: null, ports: { ...DEFAULT_PORTS, ...options.ports }, database: "asset_management", discovery: false };
      writeConfig(config);
    }
    createSecrets();
    const secrets = { ...loadAdminSecrets(), ...loadAppSecrets() };
    let created = false;
    try {
      created = initCluster(secrets);
      const startedHere = startServer(config);
      try {
        await ensureRoles(config, secrets);
        if (!options.forRestore) await prepareDatabase(config, secrets);
      } finally {
        if (startedHere) stopServer();
      }
    } finally {
      rmSync4(where.bootstrapDir, { recursive: true, force: true });
    }
    return { config, created };
  } finally {
    release();
  }
}
function runApp(config) {
  const { appPassword } = loadAppSecrets();
  const run = programs();
  return spawn(run.node, [run.next, "start", "-H", "127.0.0.1", "-p", String(config.ports.app)], {
    cwd: run.app,
    // Its output goes where ours goes. Its input is nobody's: whoever started us may be talking to us on ours.
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
    env: { ...process.env, NODE_ENV: "production", DATABASE_URL: databaseUrl(APP_ROLE, appPassword, config), LR3_FILES_DIR: paths().files, PORT: String(config.ports.app), HOSTNAME: "127.0.0.1" }
  });
}
async function main(command) {
  const standalone = await Promise.resolve().then(() => (init_standalone(), standalone_exports));
  if (command === "standalone") await standalone.runStandalone();
  else if (command === "standalone-backup") {
    if (!process.argv[3]) throw new Error("Say which new folder the backup should go into.");
    const made = await standalone.standaloneBackup(process.argv[3]);
    console.log(`Backup made in ${made.folder}: database ${made.manifest.dump.bytes} bytes, ${made.manifest.files.count} uploaded files.`);
  } else if (command === "standalone-restore") {
    if (!process.argv[3]) throw new Error("Say which backup folder to restore.");
    const done = await standalone.standaloneRestore(process.argv[3]);
    console.log(`Restored the backup made at ${done.madeAt}.${done.keptDatabase ? ` What was here before is kept as the database ${done.keptDatabase}${done.keptFiles ? ` and the folder ${done.keptFiles}` : ""}.` : ""}`);
  } else {
    console.log("Usage: standalone | standalone-backup <folder> | standalone-restore <folder>");
    process.exitCode = 1;
  }
}
var init_cli = __esm({
  "hosting/cli.ts"() {
    init_backup();
    init_config();
    init_database();
    init_secrets();
    if (process.argv[1] && path6.resolve(process.argv[1]).replace(/\.(ts|mjs)$/, "") === import.meta.filename.replace(/\.(ts|mjs)$/, "")) {
      main(process.argv[2]).catch((error) => {
        console.error(error.message);
        process.exit(1);
      });
    }
  }
});
init_cli();
export {
  init,
  runApp
};
