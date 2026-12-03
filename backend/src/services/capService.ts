type Position = number[];
type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "MultiLineString"; coordinates: Position[][] }
  | { type: "GeometryCollection"; geometries: Geometry[] };

export interface CapAlertRecord {
  id: string;
  cap_identifier: string;
  sender: string;
  sender_name: string | null;
  sent: Date | string;
  status: string;
  msg_type: string;
  scope: string;
  restriction: string | null;
  addresses: string | null;
  code: string[];
  note: string | null;
  cap_references: string | null;
  incidents: string | null;
  category: string;
  event: string;
  response_type: string[];
  urgency: string;
  severity: string;
  certainty: string;
  headline: string | null;
  description: string | null;
  instruction: string | null;
  web: string | null;
  contact: string | null;
  effective: Date | string | null;
  onset: Date | string | null;
  expires: Date | string | null;
  area_desc: string;
  geometry: Geometry;
}

const xmlEscape = (value: unknown): string => String(value ?? "")
  .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&apos;");

const element = (name: string, value: unknown): string =>
  value === null || value === undefined || value === "" ? "" : `<${name}>${xmlEscape(value)}</${name}>`;

const listElements = (name: string, values: string[]): string =>
  values.map((value) => element(name, value)).join("");

function outerBoundaryRings(geometry: Geometry): Position[][] {
  if (geometry.type === "Polygon") return [geometry.coordinates[0] ?? []];
  if (geometry.type === "MultiPolygon") return geometry.coordinates.map((polygon) => polygon[0] ?? []);
  return [];
}

function buildArea(record: CapAlertRecord): string {
  const polygonXml = outerBoundaryRings(record.geometry)
    .filter((ring) => ring.length >= 4)
    .map((ring) => element("polygon", ring.map((position) => `${position[1]},${position[0]}`).join(" ")))
    .join("");
  return `<area>${element("areaDesc", record.area_desc)}${polygonXml}</area>`;
}

/** Serialize one persisted alert as an OASIS CAP 1.2 alert document. */
export function serializeCap12(record: CapAlertRecord): string {
  const sent = new Date(record.sent).toISOString();
  const info = [
    element("language", "en-US"),
    listElements("category", [record.category]),
    element("event", record.event),
    listElements("responseType", record.response_type.length ? record.response_type : ["Monitor"]),
    element("urgency", record.urgency),
    element("severity", record.severity),
    element("certainty", record.certainty),
    element("effective", record.effective ? new Date(record.effective).toISOString() : null),
    element("onset", record.onset ? new Date(record.onset).toISOString() : null),
    element("expires", record.expires ? new Date(record.expires).toISOString() : null),
    element("senderName", record.sender_name),
    element("headline", record.headline),
    element("description", record.description),
    element("instruction", record.instruction),
    element("web", record.web),
    element("contact", record.contact),
    buildArea(record),
  ].join("");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">',
    element("identifier", record.cap_identifier),
    element("sender", record.sender),
    element("sent", sent),
    element("status", record.status),
    element("msgType", record.msg_type),
    element("scope", record.scope),
    element("restriction", record.restriction),
    element("addresses", record.addresses),
    listElements("code", record.code),
    element("note", record.note),
    element("references", record.cap_references),
    element("incidents", record.incidents),
    `<info>${info}</info>`,
    "</alert>",
  ].join("");
}

/** Return a GeoJSON FeatureCollection from rows already converted by PostGIS. */
export function toAlertFeatureCollection(rows: Array<Record<string, unknown>>): {
  type: "FeatureCollection";
  features: Array<{ type: "Feature"; id: string; geometry: Geometry; properties: Record<string, unknown> }>;
} {
  return {
    type: "FeatureCollection",
    features: rows.map((row) => ({
      type: "Feature",
      id: String(row.id),
      geometry: row.geometry as Geometry,
      properties: Object.fromEntries(Object.entries(row).filter(([key]) => key !== "geometry")),
    })),
  };
}
