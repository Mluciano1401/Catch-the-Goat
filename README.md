# Atrapa al Objetivo

Videojuego multijugador web en tiempo real inspirado en *Atrapa la Bandera*, pero la "bandera" es un jugador: **el Objetivo, una oveja**. Dos equipos de cazadores (Rojo y Azul) compiten por encontrarla, capturarla y llevarla a su fuerte, mientras la oveja se esconde, huye y usa objetos para sobrevivir.

Se juega en **3D** (Three.js, cámara en tercera persona) o en la **vista 2D clásica**; se elige en el menú principal. Ambas usan el mismo servidor y las mismas reglas, así que en una misma sala cada jugador puede usar la vista que prefiera.

## Requisitos

- Node.js 18 o superior
- Un navegador con WebGL para la vista 3D (cualquier Chrome, Edge o Firefox actual)

## Cómo ejecutarlo

```powershell
npm install
npm start
```

Abre `http://localhost:3000`. Al iniciar, la consola también muestra la dirección de red local (por ejemplo `http://192.168.1.20:3000`) para que otras personas en la misma red se unan desde su navegador.

Para jugar solo: pulsa **⚡ Jugar ya** (crea una sala con bots si no hay ninguna abierta) e inicia la partida. Con **+ Añadir bot** puedes sumar más bots. Para probar varios jugadores en una misma PC, abre varias pestañas.

Otros comandos:

| Comando | Qué hace |
|---|---|
| `npm run dev` | Reinicia el servidor al guardar cambios |
| `npm test` | Prueba de extremo a extremo: levanta el servidor, simula dos clientes, juega una partida acelerada con bots y verifica el flujo completo |

Variables de entorno:

| Variable | Para qué sirve |
|---|---|
| `PORT` | Puerto del servidor (por defecto 3000) |
| `TRUST_PROXY` | Ponla en `1` si el servidor está detrás de un proxy (Render, Railway, Fly…), para que el límite de conexiones use la IP real del jugador |
| `MAX_CONN_PER_IP` | Conexiones simultáneas permitidas por IP (por defecto 10) |
| `RECONNECT_GRACE` | Segundos que se guarda el lugar de quien se desconecta en plena partida (por defecto 60) |
| `RANKING_FILE` | Archivo donde se guarda el ranking global (por defecto `data/ranking.json`) |
| `METRICS_TOKEN` | Si se define, `/metrics` exige `?token=…` |
| `TIME_SCALE` | Acelera la simulación; solo para pruebas |
| `TEST_PORT` | Puerto que usa `npm test` (por defecto 3999) |

## Publicarlo en internet

El servidor es un solo proceso de Node que sirve la página y el juego en el mismo puerto, así que sirve cualquier servicio que ejecute Node y permita WebSockets.

**Render (gratis):** sube el proyecto a un repositorio de GitHub y en Render elige **New → Blueprint** con ese repositorio. El archivo `render.yaml` ya trae la configuración (instalación, arranque, comprobación de salud en `/health` y `TRUST_PROXY`). Al terminar, Render te da una dirección `https://….onrender.com` que puedes compartir; los enlaces de invitación usan esa dirección automáticamente.

**Otros servicios** (Railway, Fly.io, un VPS): comando de instalación `npm ci --omit=dev`, comando de arranque `npm start`, y define `TRUST_PROXY=1` si hay un proxy delante.

Ten en cuenta:

- **Una sola instancia.** Las salas viven en la memoria del proceso; si el servicio arranca varias copias, los jugadores de una no verían las salas de otra.
- **Plan gratuito de Render:** el servidor se duerme tras unos minutos sin visitas y tarda unos segundos en despertar; un reinicio cierra todas las salas.
- **El ranking se guarda en un archivo.** En el plan gratuito de Render el disco se borra en cada despliegue o reinicio, así que el ranking vuelve a cero. Para conservarlo, usa un disco persistente (planes de pago de Render, volúmenes de Railway o Fly.io) y apunta `RANKING_FILE` a él.
- **Elige una región cercana** a tus jugadores. La predicción oculta la latencia en tu propio movimiento, pero a los demás los ves con algo de retraso; el HUD muestra tu ping junto al botón Salir.
- **Métricas:** `GET /metrics` devuelve en JSON conexiones, salas, partidas jugadas y su duración media, victorias por bando, reconexiones y más. Define `METRICS_TOKEN` para que no sea pública.

## Niveles y temporadas

### Niveles

Cada nivel tiene un generador de mapas propio (el mapa sigue siendo nuevo en cada partida y simétrico para ambos equipos) y una mecánica distinta:

| # | Nivel | Escenario | Mecánica |
|---|---|---|---|
| 1 | 🌾 Pradera | Campo abierto con muros de piedra y arbustos | El clásico, sin trucos de terreno |
| 2 | 🌲 Bosque Profundo | Árboles y maleza por todas partes, un claro en el centro | La visión baja un 20%; ideal para la oveja |
| 3 | 🚜 La Granja | Corrales con cercas, graneros y pacas de heno | Las pacas sirven de escondite; los corrales tienen pocas salidas |
| 4 | 🌊 Río del Valle | Un río parte el mapa; pocos puentes y un estanque | En el agua se nada a 55% de velocidad |
| 5 | 🌀 Laberinto de Setos | Pasillos estrechos alrededor de una plaza central | Los objetos aparecen más seguido; hay pocos escondites |

En la sala, el anfitrión elige **Rotación** (por defecto: los 5 niveles en orden, uno por partida), **Aleatorio** o un nivel fijo.

### ⛈️ Modo tormenta (todos los niveles)

En todos los niveles llegan tormentas durante la partida:

- **Cuándo:** la primera llega entre 15 y 25 s después de que salen los cazadores; luego hay 28–40 s de calma entre una y otra. Cada tormenta se **avisa 5 s antes** (mensaje, cartel y trueno lejano) y dura **18 s**. El HUD muestra la cuenta atrás junto al reloj.
- **Lluvia:** la visión de todos baja al **70%** (el círculo de visión se encoge y la pantalla se oscurece).
- **Viento:** empuja a todos en una dirección (38 px/s, distinta en cada tormenta; el aviso dice de dónde sopla). Se nota sobre todo al cargar a la oveja contra el viento.
- **Rayos:** cada 1,3–2,3 s aparece una **marca ⚡** en el suelo (casi siempre cerca de alguien). A los 1,4 s cae el rayo: quien siga dentro queda **aturdido 1,5 s**, y si cargaba a la oveja, la suelta. Las marcas las ven todos, también en el minimapa, y un cartel avisa si estás dentro de una. El **escudo 🛡️** protege y dentro de los **fuertes** no cae ningún rayo.
- Los bots también salen de las marcas y compensan en parte el viento. Todos los valores están en `STORM` (`shared/constants.js`).

### Temporadas (según la fecha)

La temporada no se configura: el juego usa siempre la del calendario (hemisferio norte). La sala muestra cuál toca en la tarjeta de la próxima partida.

| Temporada | Fechas | Aspecto | Cambio en el juego |
|---|---|---|---|
| 🌸 Primavera | 20 mar – 20 jun | Flores, arbustos en flor, pétalos | Charcos de barro (70% de velocidad); los objetos aparecen 15% más seguido |
| ☀️ Verano | 21 jun – 21 sep | Verde intenso, cielo despejado, luciérnagas | Visión +10% |
| 🍂 Otoño | 22 sep – 20 dic | Árboles naranjas, hojas que caen | Montones de hojas: más escondites |
| ❄️ Invierno | 21 dic – 19 mar | Nieve en el suelo, árboles y rocas; nevada | El agua se congela y **resbala** (cuesta frenar y girar); visión −10% |

### Eventos

En ciertas fechas se activan además eventos de temporada:

- 🎃 **Halloween** (15 oct – 2 nov): calabazas iluminadas por el mapa y un cielo morado.
- 🎄 **Navidad** (10 dic – 6 ene): regalos por el mapa y un pino con estrella junto a cada fuerte.

Variables de entorno relacionadas: `HEMISPHERE=south` invierte las temporadas para el hemisferio sur, y `FAKE_DATE=2026-12-24` simula otra fecha (útil para probar eventos).

## Personajes personalizables

En la sala, el panel **Tu personaje** tiene una vista previa 3D y dos pestañas:

- **Cazador:** sexo (cuerpo masculino o femenino), tono de piel, peinado (corto, largo, coleta, moño, rizado, trenzas, rapado), color de pelo, rostro (bigote, barba, pecas, rubor), expresión (feliz, muy alegre, guiño, sorprendido, serio, enojado, triste), gafas (gafas, gafas de sol, parche, antifaz), sombrero (safari, gorra, boina, casco, vaquero, gorro de lana, bruja, Santa, corona), pantalón, cuello (bufanda, pañuelo, collar, corbata), espalda (mochila, capa, alas, jetpack), herramienta (red, lazo, linterna, silbato) y color de accesorios. El chaleco siempre lleva el color del equipo.
- **Oveja:** sexo (**oveja** o **carnero** con cuernos enroscados), lana, cara, expresión (las mismas 7 que el cazador), accesorio de cabeza (lazo, gorrito, corona, flor, bruja, Santa, vaquero), de cuello (campana, bufanda, collar de flores, pajarita) y de ojos (gafas de sol, gafas, pestañas largas).

La elección se guarda en el navegador y el servidor la valida contra la lista de opciones. Las selecciones de la versión anterior se convierten solas. Los bots reciben un aspecto aleatorio.

## Música y sonido

Todo el audio se genera en el navegador con Web Audio; no hay archivos de sonido.

- **Música:** un secuenciador con bajo, acordes, arpegio, melodía y batería. Cambia según la pantalla (menú tranquilo → redoble durante la presentación del rol → tema de partida → **tensión** más rápida en los últimos 30 s o cuando alguien carga a la oveja) y según la temporada o el evento: primavera en mayor con flauta, verano brillante, otoño en menor, invierno con campanitas, **Halloween** con órgano en menor armónico y **Navidad** con cascabeles.
- **Efectos:** botones, sorteo del rol, cuenta regresiva, recoger y usar cada objeto (cada uno con su sonido), placajes (más suaves si están lejos), golpes, trampas, congelación, **balidos** sintetizados al capturar a la oveja, forcejeo, escape, revelación, pasos según el terreno (césped, agua, hielo, barro), aviso de los últimos 10 segundos y melodía de victoria o derrota.
- **Controles:** botón 🔊 con volumen de música y efectos (arriba a la derecha, o junto a Ayuda durante la partida) y la tecla `M` para silenciar. La configuración se recuerda en el navegador.

El audio arranca al pulsar **JUGAR**, porque los navegadores no permiten reproducir sonido antes de que el usuario interactúe con la página.

## Progreso y ranking

**Tu progreso** (en el menú) se guarda solo en tu navegador (`localStorage`):

- **Experiencia y nivel:** cada partida da XP (20 por jugar, 30 por ganar, 20 extra si ganas siendo la oveja, 10 por captura, 12 por escape, 4 por placaje, 2 por objeto). Cada nivel cuesta 50 XP más que el anterior. Tu nivel se ve junto a tu nombre en la sala.
- **Retos diarios:** 3 retos al día (los mismos para todos), por ejemplo «Haz 6 placajes». Cada uno da 50 XP.
- **Logros:** 12 logros, como «Oveja escurridiza» (gana siendo la oveja) o «Trotamundos» (juega en los 5 niveles).
- **Estadísticas:** partidas, victorias, partidas como oveja, capturas, placajes, escapes y objetos usados.

La pantalla de resultados muestra la XP ganada, si subiste de nivel y los retos o logros que conseguiste.

**Ranking global** (Hoy, Semana y Siempre): partida jugada 1 punto, victoria 10, captura 3, escape 3, placaje 1. Solo cuentan las partidas con **al menos 2 personas**, para que no se pueda subir jugando solo contra bots. No hay cuentas: tu navegador guarda una clave aleatoria que te identifica ante el servidor y nunca se muestra a otros jugadores; el ranking muestra el último nombre que usaste. Dos pestañas del mismo navegador cuentan como una persona.

## Emotes

En la partida, el botón 😀 (o las teclas `3` a `8`) muestra un emote sobre tu personaje: 👋 Hola, 👍 ¡Bien!, 😂 Jaja, 😡 Grr, 🐑 ¡Beee!, ❗ ¡Por aquí!. No hay chat libre. Solo ven el emote quienes pueden ver a tu personaje, así que la oveja escondida no se delata.

## Detalles

- **Consejos:** en tus 3 primeras partidas aparecen consejos en el momento en que sirven (al empezar, al recoger un objeto, al capturar o ser capturado…).
- **Cambiar de pestaña:** tu personaje se detiene y, al volver, un aviso te lo recuerda. Si la partida empieza mientras miras otra pestaña, el título de la pestaña parpadea.
- **Instalable:** el juego tiene manifiesto e íconos, así que el navegador ofrece instalarlo como aplicación (en móvil se abre a pantalla completa y en horizontal). No usa service worker, porque sin servidor no se puede jugar.

## Flujo de pantallas

1. **Inicio:** la portada de *Catch the Goat* con el botón **JUGAR** (también con `Enter` o tocando la pantalla) y la temporada actual.
2. **Menú:** nombre, vista 3D/2D, **⚡ Jugar ya** (entra a la sala pública en espera con más jugadores o crea una con bots), **🔒 Crear sala privada** (una sala propia para jugar con amigos; se comparte con el código o el enlace) o unirse a una sala privada con su código. Cada botón lleva debajo una línea que explica qué hace. Las salas públicas aparecen en **Salas abiertas**, identificadas por su anfitrión.
   - **Anfitrión:** en la lista de jugadores puede **sacar** a cualquiera (✕; una persona sacada no puede volver a entrar a esa sala) y **ceder el mando** a otra persona (♛ Ceder). Si el anfitrión se va, el mando pasa a otra persona automáticamente.
   - **Privada o pública:** lo decide el anfitrión en la sala. Solo las privadas muestran un código (6 caracteres); las públicas no tienen código visible y se entra desde la lista.
   - **Enlace de invitación:** en la sala, **Copiar enlace** copia una dirección como `http://localhost:3000/?sala=ABC123`. Quien la abra entra directo a esa sala al pulsar JUGAR. La barra de direcciones muestra siempre el enlace de la sala actual.
3. **Sala:** personaje, nivel y reglas (la temporada la pone el calendario).
4. **Presentación del rol** (5 s): un sorteo animado termina en tu rol, con tu personaje en 3D, tu objetivo, tu equipo, tus rivales y el escenario. El servidor mantiene a todos congelados durante esta fase, así que nadie pierde tiempo de juego.
5. **Partida** (cuenta regresiva de 3 s) y **resultados**.

La portada está en `client/img/cover.jpg` (1024×576, y `cover-small.jpg` de 640×360 para pantallas pequeñas y el fondo desenfocado). Ambas salen de `assets/catch-the-goat-cover.jfif`. Los íconos de `client/img/icons/` son un recorte de la oveja de `promo/catch-the-goat-cover-vertical.jfif`. Los archivos `.jfif` son JPEG; en la web se publican con la extensión estándar `.jpg`.

## Reglas

- **Inicio:** tras la presentación del rol, un jugador al azar es el Objetivo; el resto se reparte alternadamente entre Rojo y Azul. Hay 3 s de cuenta regresiva y luego el Objetivo tiene 6 s de ventaja antes de que los cazadores salgan de sus fuertes.
- **Captura:** un cazador captura al Objetivo con solo tocarlo y pasa a cargarlo (se mueve más lento).
- **Combate:** `Espacio` hace un placaje que aturde a un rival cercano. Si el derribado cargaba al Objetivo, este queda libre (con 2.2 s de inmunidad).
- **Forcejeo:** si te capturan, pulsa `Espacio` repetidamente para llenar la barra y liberarte.
- **Visibilidad:** hay niebla de guerra. Cada equipo comparte visión; los muros bloquean la línea de vista y los arbustos ocultan a quien esté dentro. Cada 30 s la posición del Objetivo se revela a todos durante 3 s.
- **Victoria:**
  - Un equipo gana si lleva al Objetivo a su fuerte.
  - El Objetivo gana si sobrevive hasta que se agota el tiempo.
  - Condición extra (configurable): el Objetivo gana si escapa N veces (3 o 5, o desactivada).

### Objetos

Aparecen al azar por el mapa cada 7 s (máximo 8 a la vez). Se recogen pasando por encima (2 casillas de inventario) y se usan con `1`/`2` o `Q`/`E`.

| Objeto | Efecto |
|---|---|
| ⚡ Botas veloces | +55% de velocidad, 5 s |
| 👻 Capa | Invisible para los rivales, 5 s |
| 📡 Radar | Cazador: revela al Objetivo a todo su equipo. Objetivo: ve a todos los cazadores |
| 🕸️ Trampa | Inmoviliza 2.2 s al primer rival que la pise (solo tu bando la ve) |
| 💨 Bomba de humo | Nube que oculta a quien esté dentro; si te están cargando, te libera |
| ❄️ Granada de hielo | Ralentiza a los rivales cercanos a la mitad, 3 s |
| 🛡️ Escudo | Inmune a placajes, trampas, hielo y captura, 4 s |

### Controles

`WASD` / flechas: moverse · `Espacio`: placaje (cazador) o forcejear (Objetivo) · `1` `2` o `Q` `E`: usar objeto · `3`–`8`: emotes · `H`: ayuda · `F3`: panel de rendimiento · rueda del ratón: acercar/alejar la cámara (3D)

**En móvil o tableta:** toca y arrastra en la mitad izquierda de la pantalla para moverte (aparece un joystick donde pones el dedo); toca la mitad derecha para el placaje o para forcejear; toca las casillas de objetos de la barra inferior para usarlos. Los controles táctiles se activan solos en dispositivos cuyo puntero principal es táctil.

## Arquitectura

```
server/
  index.js    Express (archivos estáticos) + Socket.IO
  rooms.js    Salas: privadas (código de 6 caracteres) o públicas (lista «Salas abiertas»), partida rápida,
              bots (automáticos en partida rápida), anfitrión, reconexión, bucle de paso fijo a 30 pasos/s
  limits.js   Límites de frecuencia por conexión y de conexiones por IP
  ranking.js  Ranking global por día, semana y siempre, guardado en un archivo JSON
  game.js     Simulación autoritativa: movimiento y colisiones, capturas, placajes,
              objetos, trampas, humo, visibilidad, condiciones de victoria y snapshots
  map.js      Generadores de mapa por nivel, cambios por temporada, decoración de eventos,
              colisiones, línea de vista, BFS
  bots.js     IA de cazadores y del Objetivo (también reemplaza a quien se desconecta)
shared/
  constants.js  Reglas y balance compartidos por servidor y cliente
  levels.js     Niveles, temporadas, eventos, paletas y detección de temporada por fecha
  movement.js   Colisiones y paso de movimiento (los usan el servidor y la predicción del cliente)
client/
  index.html, css/style.css
  js/main.js       Menú, sala, selector de vista y conexión
  js/game.js       Cliente base + render 2D: red, interpolación, entrada (teclado y táctil), latencia, HUD, minimapa
  js/game3d.js     Render 3D (hereda de game.js): escena, cámara, efectos, niebla por shader
  js/models.js     Modelos low-poly procedurales del cazador y la oveja, con animación
  js/customize.js  Panel de personalización con vista previa 3D
  js/progress.js   Experiencia, nivel, logros, retos diarios y estadísticas (localStorage)
  js/rolereveal.js Presentación del rol antes de entrar al escenario
  js/audio.js      Música (secuenciador) y efectos de sonido sintetizados
  img/             Portada de la pantalla de inicio
test/
  simulate.js   Prueba de extremo a extremo
```

Decisiones clave:

- **Servidor autoritativo.** El cliente solo envía la dirección de movimiento y las acciones; el servidor valida todo (rangos, enfriamientos, inventario).
- **Niebla de guerra en el servidor.** Cada grupo (Rojo, Azul, Objetivo) recibe solo los jugadores que puede ver, así que no se puede hacer trampa leyendo el tráfico de red.
- **Un servidor, dos vistas.** La vista 3D solo cambia el render: hereda del cliente 2D toda la red, la entrada y el HUD.
- **Niebla en 3D.** Se pinta una máscara de visión en un canvas cada cuadro y un pequeño parche de shader oscurece el suelo, los muros y los arbustos fuera del alcance de tu equipo.
- **Bucle de paso fijo en el servidor.** Se simulan pasos exactos de 1/30 s según el tiempo real transcurrido (con un acumulador). En Windows los temporizadores tienen ~15,6 ms de precisión y un `setInterval` de 33 ms terminaba en ~47 ms (21 actualizaciones por segundo); así el promedio es siempre 30 y cada snapshot avanza exactamente un paso.
- **Estados volátiles.** Los snapshots se envían con `volatile`: si la conexión de alguien se atasca, se descarta el estado viejo en vez de encolarlo, y el retraso no se acumula. Los eventos (capturas, objetos…) sí son fiables. El cliente conecta por WebSocket desde el principio (con polling solo si la red lo bloquea).
- **Interpolación con colchón adaptable.** A los demás jugadores se los dibuja un poco en el pasado, entre dos snapshots. El colchón se calcula con lo que realmente pasa en la red (separación entre snapshots y cuánto se atrasan los que llegan tarde, entre 50 y 250 ms), y el instante que se dibuja se corrige como mucho un 8% por cuadro para que los cambios no se vean como saltos. Si un snapshot se atrasa, se extrapola hasta 100 ms en vez de congelar a todos.
- **Predicción del movimiento propio.** Tu personaje se mueve en cuanto pulsas una tecla: el cliente simula su propio movimiento con el mismo código que el servidor (`shared/movement.js`: colisiones, agua, barro, hielo, fuerte) y compara lo que predijo hace un ping con lo que dice el servidor, corrigiendo la diferencia poco a poco. Si la diferencia es grande (por ejemplo, al soltarte tras ser cargado) salta directo a la posición del servidor. Mientras te cargan no se predice.
- **Compensación de latencia en los placajes.** El servidor guarda las posiciones de los últimos 0,4 s. Al recibir un placaje, cuenta como alcance la distancia actual o la que el atacante veía en su pantalla (su ping más los 90 ms de interpolación, como mucho 250 ms), la que sea menor.
- **Mapa nuevo en cada partida**, generado con una semilla y reflejado horizontalmente para que ningún equipo tenga ventaja de terreno.
- **Desconexiones y reconexión:** si alguien se va en plena partida, un bot toma su lugar y la partida continúa. Cada pestaña tiene una clave de sesión (en `sessionStorage`); si la conexión se corta o se recarga la página, el servidor guarda el lugar durante 60 s y, al volver con la misma clave, le devuelve su personaje, su equipo y su inventario. Si la partida terminó mientras tanto, vuelve a la sala. Si estaba en la sala (sin partida), vuelve a entrar con el enlace de la barra de direcciones.
- **Límites contra abuso** (`server/limits.js`): cada conexión tiene un límite de eventos por segundo según el tipo (movimiento, acciones, el resto); lo que excede se descarta y una conexión que insiste se corta. También hay un máximo de conexiones por IP y los mensajes no pueden pasar de 16 KB.
- **Bots de relleno:** en las salas de partida rápida los bots completan el mínimo de 3 jugadores y se retiran a medida que entran humanos. En cualquier sala llena, un humano que entra reemplaza a un bot. Si el anfitrión añade o quita bots a mano, el ajuste automático se desactiva.

## Rendimiento

**Calidad gráfica automática** (no hay que configurar nada):

- **3D:** según la GPU que use el navegador. Con una dedicada (NVIDIA, AMD Radeon RX…): bordes suavizados (MSAA), materiales PBR y hasta 2× de resolución en pantallas densas. Con una integrada (Intel, etc.): sin MSAA y con materiales Lambert, mucho más baratos. Las dos empiezan con sombras.
- **2D:** como mucho 1 píxel por píxel CSS.
- **Resolución dinámica (ambas vistas):** si los cuadros tardan más de ~21 ms baja la resolución interna; en 3D, si con poca resolución aún no alcanza, apaga las sombras; cuando sobra margen, vuelve a subir. Recuerda dónde quedó para la próxima partida.

**Panel F3** (en la partida): FPS, ping, cada cuánto llegan los snapshots y cuánto varían, el colchón de interpolación, qué porcentaje de cuadros se extrapoló, la calidad y resolución activas, las llamadas de dibujo (3D) y la GPU que usa el navegador. Sirve para distinguir si el lag es de la computadora (FPS bajos) o de la red (variación alta o mucha extrapolación).

**Personajes fusionados (3D).** Cada personaje está hecho de ~60 piezas; en la partida se fusionan las de cada parte animada en una malla por material (con el color de cada pieza como color de vértice). Con 12 jugadores se pasó de ~1100 llamadas de dibujo por cuadro a menos de 200, con la misma forma exacta.

**Laptops con dos GPU** (por ejemplo Intel + NVIDIA): Windows suele hacer que el navegador use la integrada. Para usar la dedicada: *Configuración → Sistema → Pantalla → Gráficos*, elige el navegador y marca *Alto rendimiento*; después reinicia el navegador. El panel F3 muestra cuál está en uso.

Medido en una laptop con Intel UHD (i5-11400H), partida de 12 jugadores, 1920×1080:

| | Antes | Después |
|---|---|---|
| 3D | 25–31 FPS, ~50 cuadros de más de 50 ms en 14 s | ~70 FPS, 2 cuadros largos |
| 2D | ~40 FPS, ~39 cuadros largos | 60–68 FPS, 2 cuadros largos |
| Servidor en Windows | 21 actualizaciones por segundo | 30 |

## Ajustar el balance

Todo está en `shared/constants.js`: velocidades, radios de visión, duración de efectos, enfriamiento del placaje, dificultad del forcejeo, frecuencia de objetos y de revelaciones.

## Limitaciones conocidas

- La captura (tocar a la oveja) se decide con las posiciones actuales del servidor, sin compensación: con mucho ping puede parecer que la tocaste y no contar.
- La vista 3D necesita WebGL; si el navegador no lo soporta, el juego usa la 2D automáticamente.
- Las salas viven en memoria: si el servidor se reinicia, se pierden.
- Si el número de cazadores es impar, el equipo Rojo tiene un jugador más.
