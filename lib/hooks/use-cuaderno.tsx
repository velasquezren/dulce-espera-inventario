'use client';

import { createContext, useCallback, useContext, useMemo } from 'react';
import { CLAVES } from '../almacenamiento';
import type { Insumo, Pedido } from '../domain/tipos';
import { useAlmacen } from './use-almacen';

/** Linea anotada en el cuaderno antes de convertirse en pedido. */
export interface Anotacion {
  insumoId: string;
  nombre: string;
  presentacion: string;
  cantidad: number;
}

/** Datos del pedido que se está corrigiendo, si hay alguno. */
export interface Edicion {
  pedidoId: string;
  folio: string;
  fecha: string;
  motivo: string;
  anotaciones: Anotacion[];
}

interface Estado {
  borrador: Anotacion[];
  edicion: Edicion | null;
}

interface Valor {
  anotaciones: Anotacion[];
  cantidades: Map<string, number>;
  total: number;
  edicion: Edicion | null;
  fijar: (insumo: Insumo, cantidad: number) => void;
  quitar: (insumoId: string) => void;
  vaciar: () => void;
  iniciarEdicion: (pedido: Pedido) => void;
  salirEdicion: () => void;
}

const Contexto = createContext<Valor | null>(null);

const VACIO: Estado = { borrador: [], edicion: null };

/**
 * El borrador en curso y la corrección de un pedido se guardan por separado:
 * entrar a corregir no debe hacer perder lo que se estaba anotando.
 */
function normalizar(guardado: Estado | Anotacion[]): Estado {
  if (Array.isArray(guardado)) return { borrador: guardado, edicion: null };
  return { borrador: guardado?.borrador ?? [], edicion: guardado?.edicion ?? null };
}

function aplicar(lista: Anotacion[], insumo: Insumo, cantidad: number): Anotacion[] {
  const valor = Math.max(0, Math.floor(cantidad));
  if (valor === 0) return lista.filter((a) => a.insumoId !== insumo.id);

  const indice = lista.findIndex((a) => a.insumoId === insumo.id);
  if (indice === -1) {
    return [
      ...lista,
      {
        insumoId: insumo.id,
        nombre: insumo.nombre,
        presentacion: insumo.presentacion,
        cantidad: valor,
      },
    ];
  }

  const siguiente = [...lista];
  siguiente[indice] = { ...siguiente[indice], cantidad: valor };
  return siguiente;
}

export function CuadernoProvider({ children }: { children: React.ReactNode }) {
  const [guardado, guardar] = useAlmacen<Estado | Anotacion[]>(CLAVES.cuaderno, VACIO);
  const estado = useMemo(() => normalizar(guardado), [guardado]);

  const anotaciones = estado.edicion ? estado.edicion.anotaciones : estado.borrador;

  /** Escribe sobre la lista que está activa: la corrección si la hay, el borrador si no. */
  const cambiarActiva = useCallback(
    (transformar: (lista: Anotacion[]) => Anotacion[]) => {
      guardar((previo) => {
        const actual = normalizar(previo as Estado | Anotacion[]);
        if (actual.edicion) {
          return { ...actual, edicion: { ...actual.edicion, anotaciones: transformar(actual.edicion.anotaciones) } };
        }
        return { ...actual, borrador: transformar(actual.borrador) };
      });
    },
    [guardar],
  );

  const fijar = useCallback(
    (insumo: Insumo, cantidad: number) => cambiarActiva((lista) => aplicar(lista, insumo, cantidad)),
    [cambiarActiva],
  );

  const quitar = useCallback(
    (insumoId: string) => cambiarActiva((lista) => lista.filter((a) => a.insumoId !== insumoId)),
    [cambiarActiva],
  );

  const vaciar = useCallback(() => cambiarActiva(() => []), [cambiarActiva]);

  const iniciarEdicion = useCallback(
    (pedido: Pedido) => {
      guardar((previo) => ({
        ...normalizar(previo as Estado | Anotacion[]),
        edicion: {
          pedidoId: pedido.id,
          folio: pedido.folio,
          fecha: pedido.fecha,
          motivo: pedido.motivo,
          anotaciones: pedido.lineas.map((linea) => ({
            insumoId: linea.insumoId,
            nombre: linea.nombre,
            presentacion: linea.presentacion,
            cantidad: linea.cantidad,
          })),
        },
      }));
    },
    [guardar],
  );

  const salirEdicion = useCallback(
    () => guardar((previo) => ({ ...normalizar(previo as Estado | Anotacion[]), edicion: null })),
    [guardar],
  );

  const cantidades = useMemo(
    () => new Map(anotaciones.map((a) => [a.insumoId, a.cantidad])),
    [anotaciones],
  );

  const valor = useMemo<Valor>(
    () => ({
      anotaciones,
      cantidades,
      total: anotaciones.length,
      edicion: estado.edicion,
      fijar,
      quitar,
      vaciar,
      iniciarEdicion,
      salirEdicion,
    }),
    [anotaciones, cantidades, estado.edicion, fijar, quitar, vaciar, iniciarEdicion, salirEdicion],
  );

  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

export function useCuaderno(): Valor {
  const valor = useContext(Contexto);
  if (!valor) throw new Error('useCuaderno requiere <CuadernoProvider>');
  return valor;
}
