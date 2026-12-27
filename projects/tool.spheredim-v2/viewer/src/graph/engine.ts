/// <reference types="vite/client" />
import ELK from "elkjs/lib/elk-api";
import workerUrl from "elkjs/lib/elk-worker.min.js?url";
import { arrange, type Topology } from "./layout";

const engine = new ELK({ workerUrl, algorithms: ["layered"] });

export function layouts(shape: Topology) {
  return Promise.all([
    arrange(engine, shape, "RIGHT"),
    arrange(engine, shape, "DOWN"),
  ]);
}
