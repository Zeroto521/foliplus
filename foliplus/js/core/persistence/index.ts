// core/persistence/index
//
// The persistence kernel is core-internal shared infrastructure: core/layer
// registers the layer document and every filter-capable component registers
// its own durable record with its own codec. It is not part of the LayerAPI
// surface and third parties get no raw transaction, only the public domain API.
export { persistenceKernelOf } from "./kernel.js";
export type {
  DomainCodec,
  DomainHandle,
  LayerPath,
  RecordHandle,
  StoragePort,
} from "./type.js";
