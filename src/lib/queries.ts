import { useQuery } from "@tanstack/react-query";
import { api } from "./api.ts";
import { accessKeys, organizationKeys } from "./keys.ts";

/** Die Stammdaten der Ordnung, wie mehrere Bauteile sie abfragen */
export const useTags = (enabled = true) => useQuery({ queryKey: organizationKeys.tags, queryFn: api.tags, enabled });

export const useCorrespondents = (enabled = true) =>
  useQuery({ queryKey: organizationKeys.correspondents, queryFn: api.korrespondenten, enabled });

export const useDocumentTypes = (enabled = true) =>
  useQuery({ queryKey: organizationKeys.documentTypes, queryFn: api.dokumenttypen, enabled });

export const useFields = (enabled = true) =>
  useQuery({ queryKey: organizationKeys.fields, queryFn: api.felder, enabled });

/** Alle Zugänge; die Schnittstelle zeigt sie nur dem Inhaber */
export const useAccesses = (enabled: boolean) =>
  useQuery({ queryKey: accessKeys.accesses, queryFn: api.zugaenge, enabled });
