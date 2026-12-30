// A picture staff chose for an answer's card (Question flow). Shopify's file
// picker gives only the file's id; its address is read here with the access
// the app already has (MediaImage needs read_products OR read_files, Admin API
// 2026-10), so no new permission is asked for.

import { PICTURE_ID_RE, PICTURE_URL_RE, type AnswerPicture } from "../../engine/questions/flow";
import type { AdminGql } from "../matching/bulk";

const PICTURE_QUERY = `query AnswerPicture($id: ID!) {
  node(id: $id) { ... on MediaImage { id fileStatus image { url } } }
}`;

export type PictureResult = { status: "ok"; picture: AnswerPicture } | { status: "bad_request" | "not_found" | "not_ready"; message: string };

export async function readPicture(gql: AdminGql, id: string): Promise<PictureResult> {
  if (!PICTURE_ID_RE.test(id)) return { status: "bad_request", message: "That file isn't a picture. Choose a JPG, PNG or WebP picture." };
  const { node } = await gql<{ node: { id?: string; fileStatus?: string; image?: { url?: string } | null } | null }>(PICTURE_QUERY, { id });
  if (!node?.id) return { status: "not_found", message: "Shopify couldn't find that picture. Choose it again." };
  if (node.fileStatus === "FAILED") return { status: "not_found", message: "Shopify couldn't process that picture. Upload it again in Shopify, then choose it." };
  const url = node.image?.url;
  if (!url) return { status: "not_ready", message: "Shopify is still preparing that picture. Wait a moment, then choose it again." };
  if (!PICTURE_URL_RE.test(url)) return { status: "bad_request", message: "That picture can't be used here. Upload it in Shopify's Files under a simple name, then choose it." };
  return { status: "ok", picture: { id, url } };
}
