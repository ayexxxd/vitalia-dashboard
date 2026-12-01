# Vitalia Dashboard

Panel web para que la Cruz Roja vea todas las emergencias que manda la app de Vitalia y de donde vienen en el mapa.

Jala los datos de la API de Vitalia con `GET /emergencias` y se actualiza solo cada 10 segundos. Cuando llega una nueva suena un aviso y se marca en rojo.

## Como correrlo

La API ya vive en AWS en `https://c1eoch7yl5.execute-api.us-east-2.amazonaws.com` y el panel la trae por defecto. Basta con servir esta carpeta (`python3 -m http.server 5500 --bind 127.0.0.1`), abrir http://127.0.0.1:5500 y entrar con la clave `CRUZ_ROJA_CLAVE`.

Para correr la API local en vez de AWS:

Antes de la primera vez:

- Clona [apivitalia](https://github.com/Blackout342/apivitalia) junto a esta carpeta, que queden `apivitalia/` y `vitalia-dashboard/` lado a lado
- Instala [uv](https://docs.astral.sh/uv/) (`brew install uv`)
- Crea el `.env` de apivitalia como dice su README, con `CRUZ_ROJA_CLAVE=una-clave-larga` para el panel

Despues, desde esta carpeta pega todo esto en la terminal. Instala lo que falte, prende la API en el 8000, la pagina en el 5500 y la abre en el navegador. Con Ctrl+C se apagan las dos.

```bash
cd ../apivitalia && uv venv --allow-existing --python 3.12 .venv -q && uv pip install -q -r requirements.txt && (trap 'kill 0' EXIT; .venv/bin/uvicorn views:app --reload & (sleep 3; open http://localhost:5500) & python3 -m http.server 5500 --bind 127.0.0.1 -d ../vitalia-dashboard)
```

En la pagina entra con `http://127.0.0.1:8000` y la clave `CRUZ_ROJA_CLAVE` del `.env`.

Si la pagina vive en otro lado hay que poner esa direccion en `CORS_ORIGENES` del `.env` de la API, separadas por coma.

## Que muestra

- Cuantas emergencias hubo en los ultimos 30 minutos, en 24 horas, en total y cuantas llegaron sin cuenta
- La lista con nombre, tipo de sangre, alergias, contacto y el numero al que llamo
- El mapa con cada emergencia, las recientes en rojo
- Filtros por tiempo y busqueda por nombre o telefono
- Un chat con la app de cada persona que pidio ayuda con su cuenta
- Un boton Cerrar emergencia en cada una, y Reabrir en las cerradas
- Un boton Escribir anuncio arriba a la derecha

## Anuncios

El boton Escribir anuncio abre una ventana con titulo (hasta 120 letras) y texto (hasta 500). Al publicarlo sale en Avisos de la app, la campana de Inicio, para todas las cuentas. La API lo guarda en la tabla `aviso` sin usuario. Usa `POST /anuncios` con la clave de Cruz Roja y abajo enseña los ultimos 5 de `GET /anuncios`. Cada uno tiene un bote de basura para borrarlo con `DELETE /anuncios/{id}`.

## Mensajes con la app

Cada emergencia con cuenta tiene un boton Mensajes que abre el chat en una columna a la derecha. El chat abierto se revisa cada 4 segundos. Las que se mandaron sin cuenta no tienen chat porque la app no sabe el id de su emergencia.

Cuando la persona escribe en un chat que no esta abierto, el boton Mensajes se pone rojo con el numero de mensajes nuevos y suena el mismo aviso que una emergencia nueva. Sale de `mensajes_sin_leer` en `GET /emergencias` y se borra al abrir el chat.

El panel espera estas rutas en la API, con la misma clave de Cruz Roja

- `GET /emergencias/{id}/mensajes` regresa `[{id, emergencia_id, autor, clase, texto, creado_en}]` del mas viejo al mas nuevo y marca como leido lo de la persona. `autor` es `persona` o `cruz_roja` y `clase` es `texto` o `voz`
- `POST /emergencias/{id}/mensajes` con `{id, texto}` guarda un mensaje de Cruz Roja y lo regresa con `201`. El `id` lo pone el panel, si llega uno que ya existe la API regresa el mismo sin guardarlo otra vez

## Cerrar emergencias

Cerrar emergencia manda `PATCH /emergencias/{id}` con `{estado: "cerrada"}`. La tarjeta se queda en la lista pero gris, el chat ya no deja escribir y la app de la persona ve que se cerro y le sale el boton Listo. Reabrir manda `{estado: "abierta"}`.

En el CORS de la API `allow_methods` necesita `POST`, `PATCH` y `DELETE`, y `allow_headers` necesita `Content-Type`, si no el navegador bloquea esos botones.
