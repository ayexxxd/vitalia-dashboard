'use strict'

const INTERVALO_MS = 10000
// el chat abierto se revisa mas seguido que la lista para que las respuestas lleguen rapido
const CHAT_MS = 4000
const RECIENTE_MS = 30 * 60 * 1000
const NUEVA_MS = 60 * 1000
const RANGOS = {
  '30m': 30 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  todas: Infinity,
}
const CENTRO_INICIAL = [25.6714, -100.3098]
const TITULO = 'Vitalia Emergencias'
const COLOR_RECIENTE = '#f25050'
const COLOR_VIEJA = '#71839d'

const $ = (id) => document.getElementById(id)

function leer(almacen, clave) {
  try { return almacen.getItem(clave) } catch { return null }
}

function guardar(almacen, clave, valor) {
  try {
    if (valor == null) almacen.removeItem(clave)
    else almacen.setItem(clave, valor)
  } catch {}
}

// la clave vive solo en esta pestaña y se borra al cerrarla
const estado = {
  api: leer(localStorage, 'vitalia.api') || 'https://c1eoch7yl5.execute-api.us-east-2.amazonaws.com',
  clave: leer(sessionStorage, 'vitalia.clave') || '',
  emergencias: [],
  conocidas: null,
  nuevas: new Set(),
  seleccion: null,
  // las que tienen el historial medico abierto, para que no se cierre cuando se actualiza la lista
  abiertas: new Set(),
  rango: 'todas',
  // las resueltas no salen en la lista ni en el mapa a menos que se pidan
  verResueltas: false,
  busqueda: '',
  sinVer: 0,
  timer: null,
  // cuantos mensajes sin leer traia cada emergencia la vez pasada, para sonar cuando la persona escribe
  sinLeerAntes: new Map(),
  // id de la emergencia con el chat abierto, o null
  chat: null,
  // por emergencia, un Map de id del mensaje -> mensaje. los que se mandan desde aqui entran antes de que conteste la api
  mensajes: new Map(),
  // las emergencias cuyos mensajes ya llegaron una vez, para no decir "no hay mensajes" mientras cargan
  cargados: new Set(),
  // lo que se lleva escrito en cada chat, por si se cambia a otra emergencia antes de mandarlo
  borradores: new Map(),
  chatTimer: null,
  // sube cada que se cambia de chat. una respuesta de un chat anterior ya no pinta ni agenda nada
  chatVuelta: 0,
}

class ErrorClave extends Error {}

async function pedir(ruta, { metodo = 'GET', cuerpo, api = estado.api, clave = estado.clave } = {}) {
  let res
  try {
    res = await fetch(api.replace(/\/+$/, '') + ruta, {
      method: metodo,
      headers: {
        Authorization: 'Bearer ' + clave,
        ...(cuerpo && { 'Content-Type': 'application/json' }),
      },
      body: cuerpo && JSON.stringify(cuerpo),
      cache: 'no-store',
    })
  } catch {
    throw new Error('No se pudo conectar con la API')
  }
  const datos = await res.json().catch(() => null)
  if (res.status === 401) throw new ErrorClave(datos?.error || 'La clave no es válida')
  if (!res.ok) throw new Error(datos?.error || 'La API respondió ' + res.status)
  return datos
}

const pedirEmergencias = (api, clave) => pedir('/emergencias', { api, clave })

// la api guarda la hora en utc sin zona
function fechaUTC(texto) {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(texto) ? texto : texto + 'Z')
}

const relativo = new Intl.RelativeTimeFormat('es', { numeric: 'auto' })
// siempre en hora de Monterrey, aunque la compu este en otra zona
const ZONA = 'America/Monterrey'
const fechaCorta = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: ZONA,
})

function haceCuanto(fecha) {
  const s = Math.round((fecha - Date.now()) / 1000)
  if (Math.abs(s) < 60) return 'justo ahora'
  if (Math.abs(s) < 3600) return relativo.format(Math.round(s / 60), 'minute')
  if (Math.abs(s) < 86400) return relativo.format(Math.round(s / 3600), 'hour')
  return relativo.format(Math.round(s / 86400), 'day')
}

function esc(valor) {
  return String(valor ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ))
}

function digitos(valor) {
  return String(valor ?? '').replace(/\D/g, '')
}

function telefono(valor) {
  const d = digitos(valor)
  return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : d
}

// fecha_nacimiento viene como "1951-03-02"
function edad(fecha) {
  const partes = /^(\d{4})-(\d\d)-(\d\d)/.exec(fecha || '')
  if (!partes) return null
  const [, anio, mes, dia] = partes.map(Number)
  const hoy = new Date()
  const yaCumplio = hoy.getMonth() + 1 > mes || (hoy.getMonth() + 1 === mes && hoy.getDate() >= dia)
  const anios = hoy.getFullYear() - anio - (yaCumplio ? 0 : 1)
  return anios >= 0 && anios < 130 ? anios : null
}

const plural = (n, una, varias) => `${n} ${n === 1 ? una : varias}`

function normalizar(texto) {
  return String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

const esReciente = (e) => Date.now() - e.fecha < RECIENTE_MS
const cerrada = (e) => e.estado === 'cerrada'
const resuelta = (e) => Boolean(e.resuelta)
// las cerradas ya no van en rojo aunque sean de hace poco
const urgente = (e) => esReciente(e) && !cerrada(e)
// lo que la persona escribio en el chat y nadie del panel ha abierto
const sinLeer = (e) => e.mensajes_sin_leer || 0
const sinCuenta = (e) => !e.usuario_id
// la app solo sabe el id de la emergencia cuando la mando con cuenta, sin el no puede leer los mensajes
const tieneChat = (e) => !sinCuenta(e)
// sin cuenta la app igual puede mandar el nombre, si no lo trae queda como sin cuenta
const nombreDe = (e) => (e.datos_enviados || {}).nombre || ''

function filtradas() {
  const desde = Date.now() - RANGOS[estado.rango]
  const q = normalizar(estado.busqueda.trim())
  const qDigitos = digitos(q)
  return estado.emergencias.filter((e) => {
    if (resuelta(e) !== estado.verResueltas) return false
    if (e.fecha.getTime() < desde) return false
    if (!q) return true
    const d = e.datos_enviados || {}
    const texto = normalizar(nombreDe(e) || 'sin cuenta')
    if (texto.includes(q)) return true
    return qDigitos.length > 0 && (digitos(d.telefono).includes(qDigitos) || digitos(d.contacto).includes(qDigitos) || e.telefono_llamado.includes(qDigitos))
  })
}

/* mapa */

let mapa = null
const capaMarcadores = L.layerGroup()
const marcadores = new Map()

function iniciarMapa() {
  if (mapa) return
  mapa = L.map('mapa').setView(CENTRO_INICIAL, 12)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(mapa)
  capaMarcadores.addTo(mapa)
}

function estiloMarcador(e) {
  const reciente = urgente(e)
  const elegida = estado.seleccion === e.id
  return {
    radius: elegida ? 12 : reciente ? 9 : 7,
    color: '#ffffff',
    weight: elegida ? 3 : 2,
    fillColor: reciente ? COLOR_RECIENTE : COLOR_VIEJA,
    fillOpacity: reciente || elegida ? 0.95 : cerrada(e) ? 0.4 : 0.75,
  }
}

function popupHTML(e) {
  const d = e.datos_enviados || {}
  const nombre = esc(nombreDe(e) || (sinCuenta(e) ? 'Sin cuenta' : 'Sin nombre'))
  const sangre = sinCuenta(e) ? '' : `<br>Sangre ${esc(d.tipo_sangre || 'no sabe')}`
  const paso = e.descripcion ? `<br><em>${esc(e.descripcion)}</em>` : ''
  return `<strong>${nombre}</strong><span class="popup-hora">${haceCuanto(e.fecha)} · ${fechaCorta.format(e.fecha)}</span>${sangre}${paso}`
}

function pintarMapa(visibles) {
  const ids = new Set(visibles.map((e) => e.id))
  for (const [id, marcador] of marcadores) {
    if (!ids.has(id)) {
      capaMarcadores.removeLayer(marcador)
      marcadores.delete(id)
    }
  }
  // las viejas primero para que las recientes queden encima
  for (const e of [...visibles].reverse()) {
    let marcador = marcadores.get(e.id)
    if (!marcador) {
      marcador = L.circleMarker([e.latitud, e.longitud]).bindPopup('', { autoPan: true })
      marcador.on('click', () => seleccionar(e.id, false))
      marcador.addTo(capaMarcadores)
      marcadores.set(e.id, marcador)
    }
    marcador.setStyle(estiloMarcador(e))
    marcador.setPopupContent(popupHTML(e))
    if (urgente(e) || estado.seleccion === e.id) marcador.bringToFront()
  }
}

// el area metropolitana de Monterrey. las de fuera (como el simulador en California) siguen en la lista pero no mueven el mapa
const AREA_MONTERREY = { latMin: 25.3, latMax: 26.1, lngMin: -100.75, lngMax: -99.9 }
const enMonterrey = (e) =>
  e.latitud >= AREA_MONTERREY.latMin && e.latitud <= AREA_MONTERREY.latMax &&
  e.longitud >= AREA_MONTERREY.lngMin && e.longitud <= AREA_MONTERREY.lngMax

function encuadrar() {
  const puntos = filtradas().filter(enMonterrey).map((e) => [e.latitud, e.longitud])
  if (puntos.length === 0) mapa.setView(CENTRO_INICIAL, 12)
  else if (puntos.length === 1) mapa.setView(puntos[0], 15)
  else if (puntos.length > 1) mapa.fitBounds(puntos, { padding: [40, 40], maxZoom: 15 })
}

/* lista */

function itemHTML(e) {
  const d = e.datos_enviados || {}
  const clases = [
    'emergencia',
    urgente(e) && 'reciente',
    cerrada(e) && 'cerrada',
    estado.nuevas.has(e.id) && 'nueva',
    estado.seleccion === e.id && 'activa',
  ].filter(Boolean).join(' ')
  const lat = Number(e.latitud).toFixed(6)
  const lng = Number(e.longitud).toFixed(6)

  const nombre = nombreDe(e)
    ? `<span class="em-nombre">${esc(nombreDe(e))}</span>`
    : `<span class="em-nombre anonimo">${sinCuenta(e) ? 'Sin cuenta' : 'Sin nombre'}</span>`

  const insignia = cerrada(e)
    ? '<span class="insignia apagada">Cerrada</span>'
    : urgente(e)
      ? '<span class="insignia critica"><span class="pulso" aria-hidden="true"></span>Reciente</span>'
      : ''

  // la api dice de donde vino en origen, las viejas no lo tienen
  const desde = { telefono: 'desde el celular ', reloj: 'desde el reloj ' }[e.origen] || ''
  const anios = edad(d.fecha_nacimiento)
  const ficha = sinCuenta(e)
    ? `<p class="em-nota">Enviada ${desde}sin cuenta, no hay ficha médica.</p>`
    : `<p class="em-ficha">
        ${anios === null ? '' : `<span><b>Edad</b> ${anios} años</span>`}
        <span><b>Sangre</b> ${esc(d.tipo_sangre || 'no sabe')}</span>
        <span><b>Alergias</b> ${esc(d.alergias || 'ninguna')}</span>
      </p>`

  // el telefono de la persona, para llamarle directo. las de antes de que la api lo guardara no lo traen
  const suTelefono = d.telefono
    ? `<a class="em-telefono" href="tel:${digitos(d.telefono)}">${esc(telefono(d.telefono))}</a>`
    : '<span class="em-telefono sin">Sin teléfono</span>'

  // el numero son los mensajes de la persona que nadie del panel ha leido
  const nuevos = sinLeer(e)
  const mensajes = nuevos
    ? `<button type="button" class="accion con-nuevos" data-chat="${esc(e.id)}" aria-pressed="${estado.chat === e.id}"
        aria-label="Mensajes, ${plural(nuevos, 'nuevo', 'nuevos')}">Mensajes <span class="num" aria-hidden="true">${nuevos}</span></button>`
    : `<button type="button" class="accion" data-chat="${esc(e.id)}" aria-pressed="${estado.chat === e.id}">Mensajes</button>`
  // cerrarla le termina el chat a la persona en su app
  const cambiarEstado = cerrada(e)
    ? `<button type="button" class="accion sec" data-estado="abierta" data-emergencia="${esc(e.id)}">Reabrir</button>`
    : `<button type="button" class="accion sec" data-estado="cerrada" data-emergencia="${esc(e.id)}">Cerrar emergencia</button>`

  const acciones = [
    tieneChat(e) && mensajes,
    d.contacto && `<a class="accion" href="tel:${digitos(d.contacto)}">Contacto · ${esc(telefono(d.contacto))}</a>`,
    `<a class="accion sec" href="https://www.google.com/maps/search/?api=1&query=${lat},${lng}" target="_blank" rel="noopener">Abrir en Maps</a>`,
    `<button type="button" class="accion sec" data-copiar="${lat}, ${lng}" title="${lat}, ${lng}">Copiar coordenadas</button>`,
    // las de la api vieja no traen estado y no se pueden cerrar
    e.estado && cambiarEstado,
    // las de la api vieja no traen resuelta
    'resuelta' in e && `<button type="button" class="accion sec" data-resuelta="${!resuelta(e)}" data-emergencia="${esc(e.id)}">${resuelta(e) ? 'Regresar a la lista' : 'Marcar como resuelta'}</button>`,
  ].filter(Boolean).join('')

  // lo que la persona conto con su voz despues de pedir ayuda. al darle clic se copia
  // y lo que dijo tal cual va en el title
  const paso = e.descripcion
    ? `<button type="button" class="em-paso" data-copiar="${esc(e.descripcion)}" title="${esc(e.transcripcion || 'Copiar')}">
        <b><span data-aviso>Qué pasó</span><span class="pista">Copiar</span></b>${esc(e.descripcion)}
      </button>`
    : ''

  return `<li class="${clases}" data-id="${esc(e.id)}" tabindex="0">
    <div class="em-cabeza">${nombre}${insignia}</div>
    ${suTelefono}
    <div class="em-hora"><time datetime="${e.fecha.toISOString()}" title="${fechaCorta.format(e.fecha)}">${haceCuanto(e.fecha)}</time> · llamó al ${esc(e.telefono_llamado)}</div>
    ${paso}
    ${ficha}
    <div class="em-acciones">${acciones}</div>
    ${historialHTML(e)}
  </li>`
}

// el resto del historial que la api copio al pedir ayuda. las de antes y las sin cuenta no lo traen
function historialHTML(e) {
  const d = e.datos_enviados || {}
  if (sinCuenta(e) || !Array.isArray(d.enfermedades)) return ''
  const enfermedades = d.enfermedades
  const medicinas = d.medicinas || []
  const antecedentes = d.antecedentes || []
  const contactos = d.contactos || []

  const secciones = [
    enfermedades.length && ['Enfermedades',
      `<ul class="chips">${enfermedades.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`],
    medicinas.length && ['Medicinas',
      `<ul>${medicinas.map((m) => `<li>${esc(m.nombre)}${m.dosis ? ` <span>${esc(m.dosis)}</span>` : ''}</li>`).join('')}</ul>`],
    antecedentes.length && ['Antecedentes',
      `<ul>${antecedentes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`],
    d.notas && ['Notas', `<p>${esc(d.notas)}</p>`],
    contactos.length && ['Contactos',
      `<ul>${contactos.map((c) => `<li>${esc(c.nombre)}${c.parentesco ? ` <span>${esc(c.parentesco)}</span>` : ''}
        <a href="tel:${digitos(c.telefono)}">${esc(telefono(c.telefono))}</a></li>`).join('')}</ul>`],
  ].filter(Boolean)

  const resumen = [
    enfermedades.length && plural(enfermedades.length, 'enfermedad', 'enfermedades'),
    medicinas.length && plural(medicinas.length, 'medicina', 'medicinas'),
  ].filter(Boolean).join(' · ') || (secciones.length ? '' : 'sin datos')

  const cuerpo = secciones.length
    ? secciones.map(([titulo, html]) => `<div class="hist-seccion"><b>${titulo}</b>${html}</div>`).join('')
    : '<p class="em-nota">No registró enfermedades, medicinas ni antecedentes.</p>'

  return `<details class="em-historial" data-historial="${esc(e.id)}"${estado.abiertas.has(e.id) ? ' open' : ''}>
    <summary>Historial médico <span class="hist-resumen">${resumen}</span></summary>
    ${cuerpo}
  </details>`
}

function pintarLista(visibles) {
  const enVista = estado.emergencias.filter((e) => resuelta(e) === estado.verResueltas)
  const total = enVista.length
  const abiertas = enVista.filter((e) => !cerrada(e)).length
  $('conteo').textContent = (visibles.length === total ? `${total} en total` : `${visibles.length} de ${total}`)
    + (abiertas < total ? ` · ${abiertas} ${abiertas === 1 ? 'abierta' : 'abiertas'}` : '')
  $('lista').innerHTML = visibles.length
    ? visibles.map(itemHTML).join('')
    : estado.verResueltas
      ? '<li class="vacio">No hay emergencias resueltas en este rango.</li>'
      : '<li class="vacio">Todo tranquilo por aquí. No hay emergencias en este rango.</li>'
}

function pintar() {
  const visibles = filtradas()
  pintarLista(visibles)
  pintarMapa(visibles)
  pintarChat()
  for (const boton of document.querySelectorAll('[data-rango]')) {
    boton.setAttribute('aria-pressed', String(boton.dataset.rango === estado.rango))
  }
  const n = estado.emergencias.filter(resuelta).length
  $('ver-resueltas').setAttribute('aria-pressed', String(estado.verResueltas))
  $('ver-resueltas').textContent = estado.verResueltas ? 'Ver pendientes' : `Resueltas${n ? ` (${n})` : ''}`
}

function seleccionar(id, mover = true) {
  estado.seleccion = id
  // con el chat abierto, el chat sigue a la emergencia elegida para no escribirle a otra persona
  if (estado.chat && estado.chat !== id) cambiarChat(id)
  pintar()
  const marcador = marcadores.get(id)
  if (marcador) {
    if (mover) mapa.flyTo(marcador.getLatLng(), Math.max(mapa.getZoom(), 15), { duration: 0.6 })
    marcador.openPopup()
  }
  document.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

/* mensajes con la app de la persona */

const horaCorta = new Intl.DateTimeFormat('es-MX', { hour: 'numeric', minute: '2-digit', timeZone: ZONA })
const rutaMensajes = (id) => `/emergencias/${encodeURIComponent(id)}/mensajes`
const emergenciaDelChat = () => estado.emergencias.find((e) => e.id === estado.chat)

// sin https el navegador no trae randomUUID, entonces se arma un uuid v4 a mano
function nuevoId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function mensajesDe(id) {
  let lista = estado.mensajes.get(id)
  if (!lista) estado.mensajes.set(id, (lista = new Map()))
  return lista
}

// lo que manda la api reemplaza la copia local con el mismo id, asi lo que se mando desde aqui no sale dos veces
function guardarMensajes(id, llegaron) {
  const lista = mensajesDe(id)
  for (const m of llegaron) {
    lista.set(m.id, { ...m, fecha: m.creado_en ? fechaUTC(m.creado_en) : new Date(), estado: 'enviado' })
  }
}

function mensajeHTML(m) {
  const mio = m.autor === 'cruz_roja'
  const tipo = m.clase === 'voz' ? '<span class="msj-tipo">Audio</span>' : ''
  const texto = m.texto ? esc(m.texto) : '<span class="msj-sin">Sin texto</span>'
  let pie = `<time datetime="${m.fecha.toISOString()}" title="${fechaCorta.format(m.fecha)}">${horaCorta.format(m.fecha)}</time>`
  if (m.estado === 'enviando') pie = 'Enviando…'
  if (m.estado === 'fallo') {
    pie = `<span title="${esc(m.error)}">No se envió</span> · <button type="button" data-reintentar="${esc(m.id)}">Reintentar</button>`
  }
  // sin espacios dentro de la burbuja porque respeta los saltos de linea del mensaje
  return `<li class="msj ${mio ? 'mio' : 'suyo'} ${m.estado}">
    <div class="burbuja">${tipo}${texto}</div>
    <span class="msj-pie">${pie}</span>
  </li>`
}

function contenidoChat(e, lista) {
  if (!e) return '<li class="chat-vacio">Esta emergencia ya no está en la lista.</li>'
  if (!tieneChat(e)) return '<li class="chat-vacio">Se mandó sin cuenta, así que su app no puede recibir mensajes.</li>'
  const cierre = cerrada(e) ? '<li class="chat-cierre">La emergencia está cerrada. Ya no se pueden mandar mensajes.</li>' : ''
  if (lista.length) return lista.map(mensajeHTML).join('') + cierre
  if (!estado.cargados.has(e.id)) return '<li class="chat-vacio">Cargando mensajes…</li>'
  if (cierre) return cierre
  return '<li class="chat-vacio">Aún no hay mensajes. Lo que escribas aquí le llega a su app.</li>'
}

let firmaChat = ''

function pintarChat(alFondo = false) {
  const id = estado.chat
  if (!id) return
  const e = emergenciaDelChat()
  $('chat-nombre').textContent = e ? nombreDe(e) || (sinCuenta(e) ? 'Sin cuenta' : 'Sin nombre') : 'Mensajes'
  $('chat-sub').textContent = e ? `Pidió ayuda ${haceCuanto(e.fecha)}` : ''
  const puede = Boolean(e && tieneChat(e) && !cerrada(e))
  $('chat-texto').disabled = !puede
  $('chat-enviar').disabled = !puede

  const lista = [...mensajesDe(id).values()].sort((a, b) => a.fecha - b.fecha)
  // solo se redibuja si algo cambio, asi el lector de pantalla no vuelve a leer todo en cada revision
  const firma = [id, puede, estado.cargados.has(id), ...lista.map((m) => m.id + m.estado)].join('|')
  if (firma === firmaChat && !alFondo) return
  firmaChat = firma
  const caja = $('chat-mensajes')
  // si alguien esta leyendo arriba no se le baja de golpe, solo cuando ya estaba hasta abajo
  const abajo = caja.scrollHeight - caja.scrollTop - caja.clientHeight < 80
  caja.innerHTML = contenidoChat(e, lista)
  if (alFondo || abajo) caja.scrollTop = caja.scrollHeight
}

function avisoChat(mensaje) {
  $('chat-aviso').hidden = !mensaje
  $('chat-aviso').textContent = mensaje || ''
}

async function cicloChat() {
  clearTimeout(estado.chatTimer)
  const id = estado.chat
  const vuelta = estado.chatVuelta
  const e = emergenciaDelChat()
  if (!id || !e || !tieneChat(e)) return
  try {
    const llegaron = await pedir(rutaMensajes(id))
    if (vuelta !== estado.chatVuelta) return
    guardarMensajes(id, llegaron)
    estado.cargados.add(id)
    avisoChat(null)
    pintarChat()
  } catch (err) {
    if (err instanceof ErrorClave) return salir(err.message)
    if (vuelta !== estado.chatVuelta) return
    avisoChat(err.message + '. Reintentando…')
  }
  estado.chatTimer = setTimeout(cicloChat, CHAT_MS)
}

function cambiarChat(id) {
  estado.chat = id
  estado.chatVuelta++
  firmaChat = ''
  $('chat-texto').value = estado.borradores.get(id) || ''
  ajustarAltura()
  avisoChat(null)
  pintarChat(true)
  cicloChat()
}

function abrirChat(id) {
  if (!estado.chat) {
    $('chat').hidden = false
    $('contenido').classList.add('con-chat')
    mapa.invalidateSize()
  }
  if (estado.chat !== id) cambiarChat(id)
  seleccionar(id)
  $('chat-texto').focus()
}

function cerrarChat() {
  const id = estado.chat
  if (!id) return
  estado.chat = null
  estado.chatVuelta++
  clearTimeout(estado.chatTimer)
  $('chat').hidden = true
  $('contenido').classList.remove('con-chat')
  mapa.invalidateSize()
  pintar()
  // el foco regresa al boton que abrio el chat
  document.querySelector(`[data-chat="${CSS.escape(id)}"]`)?.focus()
}

async function enviarMensaje(id, mensaje) {
  mensaje.estado = 'enviando'
  if (estado.chat === id) pintarChat(true)
  try {
    const guardado = await pedir(rutaMensajes(id), { metodo: 'POST', cuerpo: { id: mensaje.id, texto: mensaje.texto } })
    mensajesDe(id).delete(mensaje.id)
    guardarMensajes(id, [guardado])
  } catch (err) {
    if (err instanceof ErrorClave) return salir(err.message)
    // si una revision ya lo trajo de la api, la copia local ya no esta y se queda como enviado
    if (mensajesDe(id).get(mensaje.id) === mensaje) Object.assign(mensaje, { estado: 'fallo', error: err.message })
  }
  if (estado.chat === id) pintarChat()
}

function ajustarAltura() {
  const campo = $('chat-texto')
  campo.style.height = 'auto'
  campo.style.height = campo.scrollHeight + 'px'
}

/* avisos */

let audio = null

function sonar() {
  try {
    audio ??= new AudioContext()
    const t = audio.currentTime
    ;[880, 660, 880].forEach((frecuencia, i) => {
      const inicio = t + i * 0.18
      const osc = audio.createOscillator()
      const vol = audio.createGain()
      osc.frequency.value = frecuencia
      vol.gain.setValueAtTime(0.0001, inicio)
      vol.gain.exponentialRampToValueAtTime(0.2, inicio + 0.02)
      vol.gain.exponentialRampToValueAtTime(0.0001, inicio + 0.16)
      osc.connect(vol).connect(audio.destination)
      osc.start(inicio)
      osc.stop(inicio + 0.17)
    })
  } catch {}
}

function avisarNuevas(llegaron) {
  for (const e of llegaron) {
    estado.nuevas.add(e.id)
    setTimeout(() => estado.nuevas.delete(e.id), NUEVA_MS)
  }
  sonar()
  if (document.hidden) {
    estado.sinVer += llegaron.length
    document.title = `(${estado.sinVer}) ${TITULO}`
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    estado.sinVer = 0
    document.title = TITULO
  }
})

// el navegador no deja sonar hasta que alguien toca la pagina
document.addEventListener('pointerdown', () => audio?.resume(), { passive: true })

/* datos */

function recibir(datos) {
  const lista = datos
    .map((e) => ({ ...e, fecha: fechaUTC(e.creado_en) }))
    .sort((a, b) => b.fecha - a.fecha)
  const primeraVez = estado.conocidas === null
  const llegaron = primeraVez ? [] : lista.filter((e) => !estado.conocidas.has(e.id))
  // la persona escribio en un chat que no esta abierto. el abierto ya se lee solo cada 4 segundos
  const escribieron = primeraVez ? [] : lista.filter((e) =>
    estado.conocidas.has(e.id) && e.id !== estado.chat && sinLeer(e) > (estado.sinLeerAntes.get(e.id) || 0))
  estado.conocidas = new Set(lista.map((e) => e.id))
  estado.sinLeerAntes = new Map(lista.map((e) => [e.id, sinLeer(e)]))
  estado.emergencias = lista
  marcarConexion(true)
  if (llegaron.length || escribieron.length) avisarNuevas([...llegaron, ...escribieron])
  pintar()
  if (primeraVez) encuadrar()
  else if (llegaron.length && !estado.seleccion) {
    const marcador = marcadores.get(llegaron[0].id)
    if (marcador) mapa.flyTo(marcador.getLatLng(), 15, { duration: 0.8 })
  }
}

function marcarConexion(ok, mensaje) {
  // el aviso de "Sin conexión" solo se ve cuando la api falla, con el error en el title
  $('estado').hidden = ok
  $('estado').title = ok ? '' : mensaje || ''
}

async function ciclo() {
  try {
    recibir(await pedirEmergencias(estado.api, estado.clave))
  } catch (err) {
    if (err instanceof ErrorClave) return salir(err.message)
    marcarConexion(false, err.message)
  }
  estado.timer = setTimeout(ciclo, INTERVALO_MS)
}

/* entrada y salida */

function mostrarEntrada(mensaje) {
  $('panel').hidden = true
  $('entrada').hidden = false
  $('campo-api').value = estado.api
  $('campo-clave').value = ''
  $('error-entrada').hidden = !mensaje
  $('error-entrada').textContent = mensaje || ''
  $('campo-clave').focus()
}

function abrirPanel(datos) {
  $('entrada').hidden = true
  $('panel').hidden = false
  iniciarMapa()
  mapa.invalidateSize()
  recibir(datos)
  clearTimeout(estado.timer)
  estado.timer = setTimeout(ciclo, INTERVALO_MS)
}

function salir(mensaje) {
  clearTimeout(estado.timer)
  cerrarChat()
  // lo que se estaba escribiendo del anuncio no se queda para la siguiente persona que entre
  $('dialogo-anuncio').close()
  $('forma-anuncio').reset()
  anuncioId = null
  estado.sinLeerAntes.clear()
  estado.mensajes.clear()
  estado.cargados.clear()
  estado.borradores.clear()
  estado.clave = ''
  estado.emergencias = []
  estado.conocidas = null
  estado.seleccion = null
  capaMarcadores.clearLayers()
  marcadores.clear()
  guardar(sessionStorage, 'vitalia.clave', null)
  mostrarEntrada(mensaje)
}

$('forma-entrada').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const api = $('campo-api').value.trim()
  const clave = $('campo-clave').value.trim()
  const boton = $('boton-entrar')
  $('error-entrada').hidden = true
  boton.disabled = true
  boton.textContent = 'Entrando…'
  try {
    const datos = await pedirEmergencias(api, clave)
    estado.api = api
    estado.clave = clave
    guardar(localStorage, 'vitalia.api', api)
    guardar(sessionStorage, 'vitalia.clave', clave)
    abrirPanel(datos)
  } catch (err) {
    $('error-entrada').textContent = err instanceof ErrorClave
      ? err.message
      : err.message + '. Revisa la dirección y que la API tenga esta página en CORS_ORIGENES.'
    $('error-entrada').hidden = false
  } finally {
    boton.disabled = false
    boton.textContent = 'Entrar'
  }
})

/* controles */

$('boton-salir').addEventListener('click', () => salir())

/* tema claro y oscuro. el head ya puso el de inicio en <html data-tema> */

const COLOR_BARRA = { claro: '#f6f4f1', oscuro: '#111615' }

function ponerTema(tema) {
  document.documentElement.dataset.tema = tema
  document.querySelector('meta[name="theme-color"]').content = COLOR_BARRA[tema]
  $('boton-tema').setAttribute('aria-pressed', String(tema === 'oscuro'))
  $('boton-tema').title = tema === 'oscuro' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'
}

$('boton-tema').addEventListener('click', () => {
  const tema = document.documentElement.dataset.tema === 'oscuro' ? 'claro' : 'oscuro'
  guardar(localStorage, 'vitalia.tema', tema)
  ponerTema(tema)
})

// mientras nadie elija con el boton, el panel cambia junto con el sistema
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (ev) => {
  if (!leer(localStorage, 'vitalia.tema')) ponerTema(ev.matches ? 'oscuro' : 'claro')
})

$('busqueda').addEventListener('input', (ev) => {
  estado.busqueda = ev.target.value
  pintar()
})

for (const boton of document.querySelectorAll('[data-rango]')) {
  boton.addEventListener('click', () => {
    estado.rango = boton.dataset.rango
    pintar()
    encuadrar()
  })
}

// Cerrar emergencia o Reabrir. Al cerrarla la app de la persona termina su chat
async function cambiarEstado(boton) {
  const e = estado.emergencias.find((x) => x.id === boton.dataset.emergencia)
  const nuevo = boton.dataset.estado
  if (!e) return
  if (nuevo === 'cerrada' && !confirm(`¿Cerrar la emergencia de ${nombreDe(e) || 'esta persona'}? En su app se termina el chat.`)) return
  boton.disabled = true
  try {
    const actualizada = await pedir(`/emergencias/${encodeURIComponent(e.id)}`, { metodo: 'PATCH', cuerpo: { estado: nuevo } })
    Object.assign(e, actualizada, { fecha: e.fecha })
    pintar()
    avisar(nuevo === 'cerrada' ? 'Emergencia cerrada' : 'La emergencia está abierta otra vez')
  } catch (err) {
    if (err instanceof ErrorClave) return salir(err.message)
    boton.disabled = false
    avisar(err.message)
  }
}

// Marcar como resuelta la quita de la vista, sigue en la base y se puede regresar
async function cambiarResuelta(boton) {
  const e = estado.emergencias.find((x) => x.id === boton.dataset.emergencia)
  const nueva = boton.dataset.resuelta === 'true'
  if (!e) return
  boton.disabled = true
  try {
    const actualizada = await pedir(`/emergencias/${encodeURIComponent(e.id)}`, { metodo: 'PATCH', cuerpo: { resuelta: nueva } })
    Object.assign(e, actualizada, { fecha: e.fecha })
    if (estado.seleccion === e.id) estado.seleccion = null
    if (estado.chat === e.id) cerrarChat()
    pintar()
    avisar(nueva ? 'Emergencia resuelta' : 'La emergencia regresó a la lista')
  } catch (err) {
    if (err instanceof ErrorClave) return salir(err.message)
    boton.disabled = false
    avisar(err.message)
  }
}

$('ver-resueltas').addEventListener('click', () => {
  estado.verResueltas = !estado.verResueltas
  estado.seleccion = null
  pintar()
})

$('lista').addEventListener('click', (ev) => {
  const copiar = ev.target.closest('[data-copiar]')
  if (copiar) return copiarTexto(copiar)
  const chat = ev.target.closest('[data-chat]')
  if (chat) return abrirChat(chat.dataset.chat)
  const cambio = ev.target.closest('[data-estado]')
  if (cambio) return cambiarEstado(cambio)
  const resolver = ev.target.closest('[data-resuelta]')
  if (resolver) return cambiarResuelta(resolver)
  // abrir el historial no redibuja la lista, si no se cerraria solo
  if (ev.target.closest('a, summary')) return
  const item = ev.target.closest('[data-id]')
  if (item) seleccionar(item.dataset.id)
})

// toggle no sube por el arbol, por eso se escucha en captura
$('lista').addEventListener('toggle', (ev) => {
  const id = ev.target.dataset?.historial
  if (!id) return
  if (ev.target.open) estado.abiertas.add(id)
  else estado.abiertas.delete(id)
}, true)

// pone el texto de data-copiar en el portapapeles y avisa un momento que ya se copio.
// el aviso sale en el [data-aviso] de adentro, o en el boton entero si no tiene
async function copiarTexto(boton) {
  const texto = boton.dataset.copiar
  try {
    await navigator.clipboard.writeText(texto)
  } catch {
    // si el navegador no deja usar el portapapeles se copia a la antigua
    const campo = document.createElement('textarea')
    campo.value = texto
    document.body.append(campo)
    campo.select()
    document.execCommand('copy')
    campo.remove()
  }
  const aviso = boton.querySelector('[data-aviso]') || boton
  // se guarda el texto de antes una sola vez, asi dos clics seguidos no lo dejan en "Copiado"
  aviso.dataset.original ??= aviso.textContent
  aviso.textContent = 'Copiado'
  setTimeout(() => { aviso.textContent = aviso.dataset.original }, 1500)
}

$('lista').addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' && ev.key !== ' ') return
  const item = ev.target.closest('[data-id]')
  if (item && ev.target === item) {
    ev.preventDefault()
    seleccionar(item.dataset.id)
  }
})

/* anuncios. salen en Avisos de la app, la campana de Inicio, para todas las cuentas */

// lo mismo que deja la columna contenido de la tabla aviso
const MAXIMO_ANUNCIO = 500
const diaCorto = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: ZONA })
// el id se pone al empezar a escribir y se guarda hasta que se publica, asi un reintento no lo publica dos veces
let anuncioId = null
let ultimosAnuncios = []
let timerAviso = null

function abrirAnuncio() {
  anuncioId ??= nuevoId()
  $('anuncio-error').hidden = true
  contarAnuncio()
  $('dialogo-anuncio').showModal()
  $('anuncio-titulo').focus()
  cargarAnuncios()
}

function cerrarAnuncio() {
  $('dialogo-anuncio').close()
}

function contarAnuncio() {
  $('anuncio-contador').textContent = `${$('anuncio-contenido').value.length} / ${MAXIMO_ANUNCIO}`
}

async function cargarAnuncios() {
  try {
    ultimosAnuncios = await pedir('/anuncios')
  } catch (err) {
    if (err instanceof ErrorClave) return salir(err.message)
    $('anuncios-lista').innerHTML = `<li class="anuncios-vacio">${esc(err.message)}</li>`
    return
  }
  pintarAnuncios()
}

function pintarAnuncios() {
  $('anuncios-lista').innerHTML = ultimosAnuncios.length
    ? ultimosAnuncios.slice(0, 5).map((a) => {
        const fecha = new Date(a.publicado_en)
        return `<li><b title="${esc(a.titulo)}">${esc(a.titulo)}</b><time datetime="${esc(a.publicado_en)}">${diaCorto.format(fecha)}</time>
          <button type="button" class="borrar-anuncio" data-borrar-anuncio="${esc(a.id)}" aria-label="Borrar ${esc(a.titulo)}" title="Borrar">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>
          </button></li>`
      }).join('')
    : '<li class="anuncios-vacio">Todavía no hay anuncios.</li>'
}

// borrar un anuncio lo quita de Avisos en la app de todos
$('anuncios-lista').addEventListener('click', async (ev) => {
  const boton = ev.target.closest('[data-borrar-anuncio]')
  const anuncio = boton && ultimosAnuncios.find((a) => a.id === boton.dataset.borrarAnuncio)
  if (!anuncio || !confirm(`¿Borrar "${anuncio.titulo}"? Ya no va a salir en Avisos de la app.`)) return
  boton.disabled = true
  $('anuncio-error').hidden = true
  try {
    await pedir(`/anuncios/${encodeURIComponent(anuncio.id)}`, { metodo: 'DELETE' })
    ultimosAnuncios = ultimosAnuncios.filter((a) => a.id !== anuncio.id)
    pintarAnuncios()
  } catch (err) {
    if (err instanceof ErrorClave) {
      cerrarAnuncio()
      return salir(err.message)
    }
    boton.disabled = false
    $('anuncio-error').textContent = err.message
    $('anuncio-error').hidden = false
  }
})

function avisar(texto) {
  $('aviso-flotante').textContent = texto
  $('aviso-flotante').hidden = false
  clearTimeout(timerAviso)
  timerAviso = setTimeout(() => { $('aviso-flotante').hidden = true }, 4000)
}

$('boton-anuncio').addEventListener('click', abrirAnuncio)

for (const boton of document.querySelectorAll('#dialogo-anuncio [data-cerrar]')) {
  boton.addEventListener('click', cerrarAnuncio)
}

// un clic fuera de la ventana la cierra. lo escrito se queda por si se vuelve a abrir
$('dialogo-anuncio').addEventListener('click', (ev) => {
  if (ev.target === ev.currentTarget) cerrarAnuncio()
})

$('anuncio-contenido').addEventListener('input', contarAnuncio)

$('forma-anuncio').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const titulo = $('anuncio-titulo').value.trim()
  const contenido = $('anuncio-contenido').value.trim()
  if (!titulo || !contenido) {
    $('anuncio-error').textContent = 'Escribe el título y el anuncio'
    $('anuncio-error').hidden = false
    return
  }
  const boton = $('anuncio-publicar')
  boton.disabled = true
  boton.textContent = 'Publicando…'
  $('anuncio-error').hidden = true
  try {
    const nuevo = await pedir('/anuncios', { metodo: 'POST', cuerpo: { id: anuncioId, titulo, contenido } })
    anuncioId = null
    ultimosAnuncios = [nuevo, ...ultimosAnuncios.filter((a) => a.id !== nuevo.id)]
    pintarAnuncios()
    $('forma-anuncio').reset()
    contarAnuncio()
    cerrarAnuncio()
    avisar('Anuncio publicado. Ya sale en Avisos de la app.')
  } catch (err) {
    if (err instanceof ErrorClave) {
      cerrarAnuncio()
      return salir(err.message)
    }
    $('anuncio-error').textContent = err.message
    $('anuncio-error').hidden = false
  } finally {
    boton.disabled = false
    boton.textContent = 'Publicar'
  }
})

/* chat */

$('chat-forma').addEventListener('submit', (ev) => {
  ev.preventDefault()
  const id = estado.chat
  const texto = $('chat-texto').value.trim()
  if (!id || !texto) return
  // el id lo pone el panel para que si se reintenta la api no lo guarde dos veces
  const mensaje = { id: nuevoId(), autor: 'cruz_roja', clase: 'texto', texto, fecha: new Date(), estado: 'enviando' }
  mensajesDe(id).set(mensaje.id, mensaje)
  estado.borradores.delete(id)
  $('chat-texto').value = ''
  ajustarAltura()
  enviarMensaje(id, mensaje)
})

$('chat-texto').addEventListener('input', () => {
  if (estado.chat) estado.borradores.set(estado.chat, $('chat-texto').value)
  ajustarAltura()
})

// Enter manda y Shift+Enter hace otro renglon
$('chat-texto').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault()
    $('chat-forma').requestSubmit()
  }
})

$('chat-mensajes').addEventListener('click', (ev) => {
  const boton = ev.target.closest('[data-reintentar]')
  const mensaje = boton && mensajesDe(estado.chat).get(boton.dataset.reintentar)
  if (mensaje) enviarMensaje(estado.chat, mensaje)
})

$('boton-cerrar-chat').addEventListener('click', cerrarChat)

$('chat').addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') cerrarChat()
})

/* arranque */

ponerTema(document.documentElement.dataset.tema === 'oscuro' ? 'oscuro' : 'claro')

if (estado.clave) {
  pedirEmergencias(estado.api, estado.clave)
    .then(abrirPanel)
    .catch((err) => {
      if (err instanceof ErrorClave) salir(err.message)
      else mostrarEntrada(err.message)
    })
} else {
  mostrarEntrada()
}
