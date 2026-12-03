import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseXml } from "libxmljs2";

type Position = number[];
type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "MultiLineString"; coordinates: Position[][] }
  | { type: "GeometryCollection"; geometries: Geometry[] };

interface XmlDocument {
  validate(schema: XmlDocument): boolean;
  validationErrors: Array<{ toString(): string }>;
}

export class CapSerializationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CapSerializationError";
  }
}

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

const CAP_SCHEMA_PATH = resolve(__dirname, "../../schemas/CAP-v1.2.xsd");
const capSchema = parseXml(readFileSync(CAP_SCHEMA_PATH, "utf8"), {
  nonet: true,
  noent: false,
}) as unknown as XmlDocument;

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

function capDateTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("CAP timestamps must be valid dates.");
  // OASIS CAP 1.2 XSD requires seconds and an explicit +/-hh:mm timezone.
  return date.toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

function polygonRings(geometry: Geometry): Position[][] {
  if (geometry.type === "Polygon") {
    if (geometry.coordinates.length !== 1) {
      throw new CapSerializationError("CAP v1.2 cannot represent polygon interior rings; export requires a hole-free polygon.");
    }
    return [geometry.coordinates[0] ?? []];
  }
  if (geometry.type === "MultiPolygon") {
    const rings: Position[][] = [];
    for (const polygon of geometry.coordinates) {
      if (polygon.length !== 1) {
        throw new CapSerializationError("CAP v1.2 cannot represent polygon interior rings; export requires a hole-free polygon.");
      }
      if (polygon[0]) rings.push(polygon[0]);
    }
    return rings;
  }
  if (geometry.type === "GeometryCollection") {
    return geometry.geometries.flatMap(polygonRings);
  }
  throw new CapSerializationError("CAP area geometry must contain Polygon components.");
}

function buildArea(record: CapAlertRecord): string {
  const polygons = polygonRings(record.geometry);
  if (!polygons.length) throw new CapSerializationError("CAP area geometry must contain at least one polygon.");
  const polygonXml = polygons.map((ring) => {
    if (ring.length < 4) throw new CapSerializationError("CAP polygon rings must contain at least four positions.");
    const coordinates = ring.map((position) => {
      if (position.length < 2 || !Number.isFinite(position[0]) || !Number.isFinite(position[1])) {
        throw new CapSerializationError("CAP polygon coordinates must be finite latitude/longitude pairs.");
      }
      // GeoJSON positions are [longitude, latitude]; CAP polygon text is latitude,longitude.
      return `${position[1]},${position[0]}`;
    }).join(" ");
    return element("polygon", coordinates);
  }).join("");
  return `<area>${element("areaDesc", record.area_desc)}${polygonXml}</area>`;
}

/** Validate XML against the bundled, unmodified OASIS CAP v1.2 XSD. */
export function validateCap12Xml(xml: string): void {
  const document = parseXml(xml, { nonet: true, noent: false }) as unknown as XmlDocument;
  if (!document.validate(capSchema)) {
    const details = document.validationErrors.map((error) => error.toString()).join("; ");
    throw new Error(`Generated CAP v1.2 XML failed OASIS XSD validation: ${details}`);
  }
}

/** Serialize one persisted alert as an OASIS CAP 1.2 alert document. */
export function serializeCap12(record: CapAlertRecord): string {
  const info = [
    element("language", "en-US"),
    listElements("category", [record.category]),
    element("event", record.event),
    listElements("responseType", record.response_type.length ? record.response_type : ["Monitor"]),
    element("urgency", record.urgency),
    element("severity", record.severity),
    element("certainty", record.certainty),
    element("effective", record.effective ? capDateTime(record.effective) : null),
    element("onset", record.onset ? capDateTime(record.onset) : null),
    element("expires", record.expires ? capDateTime(record.expires) : null),
    element("senderName", record.sender_name),
    element("headline", record.headline),
    element("description", record.description),
    element("instruction", record.instruction),
    element("web", record.web),
    element("contact", record.contact),
    buildArea(record),
  ].join("");

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">',
    element("identifier", record.cap_identifier),
    element("sender", record.sender),
    element("sent", capDateTime(record.sent)),
    element("status", record.status),
    element("msgType", record.msg_type),
    element("scope", record.scope),
    element("restriction", record.restriction),
    element("addresses", record.addresses),
    listElements("code", record.code ?? []),
    element("note", record.note),
    element("references", record.cap_references),
    element("incidents", record.incidents),
    `<info>${info}</info>`,
    "</alert>",
  ].join("");

  // Fail closed: never serve a document that does not validate against the OASIS schema.
  validateCap12Xml(xml);
  return xml;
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
