'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Search, X } from 'lucide-react';
import { Boton } from '@/components/ui/boton';
import { Buscador } from '@/components/ui/buscador';
import { Chip } from '@/components/ui/filtros';
import { AvisoError, Esqueleto, Vacio } from '@/components/ui/estados';
import { EncabezadoPagina, Tarjeta } from '@/components/ui/superficie';
import { useAvisos } from '@/components/ui/avisos';
import { CANALES } from '@/lib/domain/canales';
import { estaAbierto, esperaRecepcion } from '@/lib/domain/estados';
import type { CanalId, Insumo } from '@/lib/domain/tipos';
import { formatoFecha } from '@/lib/formato';
import { normalizar, pluralizar } from '@/lib/texto';
import { useCatalogo } from '@/lib/hooks/use-catalogo';
import { useCuaderno } from '@/lib/hooks/use-cuaderno';
import { usePedidos } from '@/lib/hooks/use-pedidos';
import { useSesion } from '@/lib/hooks/use-sesion';
import { FilaInsumo } from './fila-insumo';
import { PanelAnotaciones } from './panel-anotaciones';

const PAGINA = 50;
const ORDEN_CANAL = new Map(CANALES.map((c, indice) => [c.id, indice]));

type Pestana = 'buscar' | 'cuaderno';
type FiltroCanal = 'todos' | 'frecuentes' | CanalId;

/** Con menos de esto, la lista de frecuentes no vale la pena como atajo. */
const MINIMO_FRECUENTES = 8;

interface Entrada {
  insumo: Insumo;
  texto: string;
}

export function VistaCuaderno() {
  const router = useRouter();
  const { avisar } = useAvisos();
  const { sesion } = useSesion();
  const { insumos, porId, estado, error, recargar } = useCatalogo();
  const { anotaciones, cantidades, total, edicion, fijar, quitar, vaciar, salirEdicion } = useCuaderno();
  const { pedidos, enviar, corregir } = usePedidos();

  const [pestana, setPestana] = useState<Pestana>('buscar');
  const [busqueda, setBusqueda] = useState('');
  const [canalElegido, setCanalActivo] = useState<FiltroCanal | null>(null);
  const [paginacion, setPaginacion] = useState({ firma: '', visibles: PAGINA });
  const [motivoEscrito, setMotivoEscrito] = useState<{ clave: string; texto: string } | null>(null);
  const [enviando, setEnviando] = useState(false);

  /**
   * El motivo acompaña a la lista activa: al entrar a corregir aparece el que
   * ya tenía el pedido, y al salir vuelve el del borrador, sin efectos.
   */
  const claveMotivo = edicion?.pedidoId ?? 'borrador';
  const motivo = motivoEscrito?.clave === claveMotivo ? motivoEscrito.texto : (edicion?.motivo ?? '');
  const escribirMotivo = useCallback(
    (texto: string) => setMotivoEscrito({ clave: claveMotivo, texto }),
    [claveMotivo],
  );

  const salirDeEdicion = useCallback(() => {
    salirEdicion();
    setMotivoEscrito(null);
  }, [salirEdicion]);

  const consulta = useDeferredValue(busqueda);
  const centinela = useRef<HTMLDivElement>(null);

  /** Indice ordenado y sin acentos: se recalcula solo cuando cambia el catalogo. */
  const indice = useMemo<Entrada[]>(
    () =>
      insumos
        .map((insumo) => ({
          insumo,
          texto: normalizar(`${insumo.nombre} ${insumo.categoria} ${insumo.presentacion}`),
        }))
        .sort((a, b) => {
          const canal = (ORDEN_CANAL.get(a.insumo.canal) ?? 9) - (ORDEN_CANAL.get(b.insumo.canal) ?? 9);
          if (canal !== 0) return canal;
          return a.insumo.nombre.localeCompare(b.insumo.nombre, 'es');
        }),
    [insumos],
  );

  /**
   * Del catálogo de 771 insumos la cocina usa apenas unas decenas. Ordenarlos
   * por las veces que se pidieron convierte una búsqueda larga en un atajo.
   */
  const frecuencia = useMemo(() => {
    const cuenta = new Map<string, number>();
    for (const pedido of pedidos) {
      for (const linea of pedido.lineas) {
        cuenta.set(linea.insumoId, (cuenta.get(linea.insumoId) ?? 0) + 1);
      }
    }
    return cuenta;
  }, [pedidos]);

  /** Lo que ya está pedido y todavía no llegó, para no pedirlo dos veces. */
  const enCamino = useMemo(() => {
    const mapa = new Map<string, string>();
    for (const pedido of pedidos) {
      if (!estaAbierto(pedido.estado) && !esperaRecepcion(pedido.estado)) continue;
      for (const linea of pedido.lineas) {
        // Solo día y mes: el aviso tiene que caber en un renglón.
        if (!mapa.has(linea.insumoId)) mapa.set(linea.insumoId, formatoFecha(pedido.fecha).slice(0, 5));
      }
    }
    return mapa;
  }, [pedidos]);

  const hayFrecuentes = frecuencia.size >= MINIMO_FRECUENTES;

  // Se abre en Todo: quien escribe un producto tiene que encontrarlo sin cambiar de filtro.
  const canalActivo: FiltroCanal = canalElegido ?? 'todos';

  const porCanal = useMemo(() => {
    const cuenta = new Map<CanalId, number>();
    for (const { insumo } of indice) cuenta.set(insumo.canal, (cuenta.get(insumo.canal) ?? 0) + 1);
    return cuenta;
  }, [indice]);

  const resultados = useMemo(() => {
    const palabras = normalizar(consulta.trim()).split(/\s+/).filter(Boolean);
    const escribiendo = palabras.length > 0;
    const coincide = ({ insumo, texto }: Entrada) => {
      if (canalActivo === 'frecuentes') {
        // Al escribir se busca en todo el catálogo: lo nunca pedido también tiene que aparecer.
        if (!escribiendo && !frecuencia.has(insumo.id)) return false;
      } else if (canalActivo !== 'todos' && insumo.canal !== canalActivo) {
        return false;
      }
      return palabras.every((palabra) => texto.includes(palabra));
    };

    const encontrados = indice.filter(coincide);
    if (canalActivo === 'frecuentes' || escribiendo) {
      // Primero lo que más se pide; el resto conserva el orden del índice.
      encontrados.sort(
        (a, b) => (frecuencia.get(b.insumo.id) ?? 0) - (frecuencia.get(a.insumo.id) ?? 0),
      );
    }
    return encontrados.map((entrada) => entrada.insumo);
  }, [indice, consulta, canalActivo, frecuencia]);

  const firma = `${consulta}|${canalActivo}`;
  const visibles = paginacion.firma === firma ? paginacion.visibles : PAGINA;
  const verMas = useCallback(() => setPaginacion({ firma, visibles: visibles + PAGINA }), [firma, visibles]);

  useEffect(() => {
    const nodo = centinela.current;
    if (!nodo || visibles >= resultados.length) return;
    const observador = new IntersectionObserver(
      (entradas) => {
        if (entradas[0]?.isIntersecting) verMas();
      },
      { rootMargin: '320px' },
    );
    observador.observe(nodo);
    return () => observador.disconnect();
  }, [visibles, resultados.length, verMas]);

  const mandar = useCallback(async () => {
    if (!sesion || anotaciones.length === 0) return;
    const lineas = anotaciones.map((a) => ({ insumoId: a.insumoId, cantidad: a.cantidad }));
    setEnviando(true);
    try {
      if (edicion) {
        await corregir(edicion.pedidoId, lineas, motivo);
        salirDeEdicion();
        avisar('Listo, el pedido quedó corregido.');
      } else {
        const { diferido } = await enviar(sesion.nombre, lineas, motivo);
        vaciar();
        setMotivoEscrito(null);
        avisar(
          diferido ? 'Sin internet: el pedido se guardó y se manda solo.' : 'Listo, el pedido ya se mandó.',
          diferido ? 'info' : 'exito',
        );
      }
      router.push('/solicitudes');
    } catch (fallo) {
      // El servidor avisa con sus palabras si el pedido ya se aprobó mientras tanto.
      const mensaje = fallo instanceof Error && fallo.message ? fallo.message : null;
      avisar(mensaje ?? (edicion ? 'No se pudo guardar el cambio.' : 'No se pudo mandar el pedido.'), 'error');
    } finally {
      setEnviando(false);
    }
  }, [anotaciones, avisar, corregir, edicion, enviar, motivo, router, salirDeEdicion, sesion, vaciar]);

  const cargando = estado === 'cargando' && insumos.length === 0;

  return (
    <div className="flex flex-col gap-5">
      <EncabezadoPagina
        titulo={edicion ? 'Corregir pedido' : 'Cuaderno'}
        descripcion={
          edicion
            ? `Cambia lo que haga falta del pedido del ${formatoFecha(edicion.fecha)} y guárdalo.`
            : 'Anota lo que falta y mándalo todo junto.'
        }
      />

      {edicion && (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-alerta-line bg-alerta-soft px-4 py-3">
          <Pencil className="size-5 shrink-0 text-alerta" aria-hidden />
          <p className="min-w-0 flex-1 text-sm font-medium text-alerta">
            Pedido {edicion.folio} · tu cuaderno quedó guardado aparte
          </p>
          <Boton variante="secundario" tamano="sm" onClick={salirDeEdicion}>
            <X className="size-4" aria-hidden />
            Salir sin cambiar
          </Boton>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Boton
          variante={pestana === 'buscar' ? 'principal' : 'secundario'}
          tamano="lg"
          onClick={() => setPestana('buscar')}
        >
          Buscar
        </Boton>
        <Boton
          variante={pestana === 'cuaderno' ? 'principal' : 'secundario'}
          tamano="lg"
          onClick={() => setPestana('cuaderno')}
        >
          {edicion ? 'El pedido' : 'Mi lista'}
          {total > 0 ? ` (${total})` : ''}
        </Boton>
      </div>

      {pestana === 'buscar' ? (
        <div className="flex flex-col gap-4">
          {error && insumos.length === 0 && (
            <AvisoError
              mensaje="No se pudo cargar la lista de productos."
              accion={
                <Boton variante="secundario" onClick={() => void recargar()}>
                  Reintentar
                </Boton>
              }
            />
          )}

          <Buscador
            etiqueta="Buscar productos"
            marcador="Escribe lo que buscas"
            valor={busqueda}
            alCambiar={setBusqueda}
          />

          <div className="flex gap-2 overflow-x-auto pb-1 sin-barra">
            <Chip activo={canalActivo === 'todos'} alPulsar={() => setCanalActivo('todos')}>
              Todo
            </Chip>
            {hayFrecuentes && (
              <Chip
                activo={canalActivo === 'frecuentes'}
                alPulsar={() => setCanalActivo('frecuentes')}
                cuenta={frecuencia.size}
              >
                Lo que más pides
              </Chip>
            )}
            {CANALES.map((canal) => (
              <Chip
                key={canal.id}
                activo={canalActivo === canal.id}
                alPulsar={() => setCanalActivo(canal.id)}
                cuenta={porCanal.get(canal.id) ?? 0}
              >
                {canal.nombreCorto}
              </Chip>
            ))}
          </div>

          {cargando ? (
            <Tarjeta relleno="ninguno">
              <div className="divide-y divide-line">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="flex items-center gap-4 px-5 py-4">
                    <div className="flex-1 space-y-2">
                      <Esqueleto className="h-4 w-2/5" />
                      <Esqueleto className="h-3.5 w-1/4" />
                    </div>
                    <Esqueleto className="h-11 w-36" />
                  </div>
                ))}
              </div>
            </Tarjeta>
          ) : resultados.length === 0 ? (
            <Vacio
              titulo="No encontramos nada"
              descripcion="Prueba con otra palabra o toca Todo para ver la lista completa."
              icono={<Search className="size-10" aria-hidden />}
            />
          ) : (
            <>
              <Tarjeta relleno="ninguno">
                <ul className="divide-y divide-line">
                  {resultados.slice(0, visibles).map((insumo) => (
                    <FilaInsumo
                      key={insumo.id}
                      insumo={insumo}
                      cantidad={cantidades.get(insumo.id) ?? 0}
                      alFijar={fijar}
                      aviso={
                        enCamino.has(insumo.id) ? `Ya pedido el ${enCamino.get(insumo.id)}` : undefined
                      }
                    />
                  ))}
                </ul>
              </Tarjeta>

              {visibles < resultados.length && (
                <div ref={centinela} className="flex justify-center">
                  <Boton variante="secundario" onClick={verMas}>
                    Ver más productos
                  </Boton>
                </div>
              )}
            </>
          )}

          {total > 0 && (
            <div className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] z-10 md:bottom-4">
              <Boton tamano="lg" ancho onClick={() => setPestana('cuaderno')} className="shadow-raised">
                {edicion ? 'Ver el pedido' : 'Ver mi lista'} · {total} {pluralizar(total, 'cosa', 'cosas')}
              </Boton>
            </div>
          )}
        </div>
      ) : (
        <PanelAnotaciones
          anotaciones={anotaciones}
          motivo={motivo}
          alCambiarMotivo={escribirMotivo}
          alCambiarCantidad={(insumoId, cantidad) => {
            const insumo = porId.get(insumoId);
            if (insumo) fijar(insumo, cantidad);
          }}
          alQuitar={quitar}
          alEnviar={mandar}
          alVerCatalogo={() => setPestana('buscar')}
          enviando={enviando}
          corrigiendo={edicion !== null}
        />
      )}
    </div>
  );
}
