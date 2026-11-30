# EVBox

Controle sus puntos de carga EVBox (Elvi, Livo, BusinessLine…) desde Gladys, **en local**, mediante el protocolo abierto OCPP 1.6J: estado del conector, potencia de carga, corriente, tensión, energía, inicio y parada de una carga y límite de la corriente de carga.

Integración no oficial, sin relación con EVBox.

## Funcionamiento

Un punto de carga OCPP se conecta a un «sistema central» (servidor) al que accede por la red. Esta integración convierte Gladys en ese sistema central: inicia un pequeño punto de acceso OCPP (el subcontenedor `ocpp`, que publica un puerto en su red) al que se conecta el punto de carga. Nada pasa por internet.

> **Importante:** un punto de carga OCPP solo habla con **un** sistema central a la vez. Una vez dirigido a Gladys, deja de estar conectado a la nube de EVBox o al servidor de su proveedor de energía o de su empresa (facturación, aplicación…). Vuelva a poner su dirección anterior para deshacerlo.

## Requisitos

- Un punto de carga EVBox compatible con **OCPP 1.6J** (OCPP sobre WebSocket/JSON), como los cargadores de pared EVBox actuales.
- Acceso a los ajustes OCPP del punto de carga (URL del servidor), desde la aplicación EVBox o a través de su instalador.
- El punto de carga y Gladys en la misma red local (el punto de acceso usa `ws://`, sin cifrado: no lo exponga a internet).

## Instalación

1. En Gladys, abra **Integraciones** y luego la tienda de integraciones externas.
2. Busque **EVBox** y haga clic en **Instalar**. La pantalla de instalación muestra el subcontenedor `ocpp` y el puerto que publica.
3. Espere a que arranquen los contenedores: la integración aparece en la lista.

## Conectar el punto de carga

1. Abra la pestaña **Configuración** de la integración. El primer bloque indica la dirección exacta, por ejemplo `ws://192.168.1.10:41234/EVB-P1234567`: la dirección de Gladys, el puerto elegido por Gladys para el punto de acceso OCPP y el **identificador** del punto de carga (normalmente su número de serie, en su etiqueta).
2. Si accede a Gladys a través de Gladys Plus o de un proxy inverso, sustituya el nombre de host por la **dirección IP local** del equipo de Gladys: el punto de carga debe alcanzarlo en su red.
3. Introduzca esta dirección como URL del servidor OCPP del punto de carga, protocolo OCPP 1.6J, y reinícielo si se le pide.
4. Unos segundos después, el punto de carga aparece en la pestaña **Descubrimiento**: añádalo. Un punto de carga con dos conectores da dos dispositivos (`#1`, `#2`).

## Configuración

| Campo                                | Función                                                                                                                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Corriente de carga máxima            | Valor máximo del control «límite de la corriente de carga» (de 6 a 80 A, 32 por defecto). Ajústelo según su instalación. Se aplica a los dispositivos añadidos después. |
| Intervalo de medidas                 | Frecuencia de envío de las medidas durante la carga (60 s por defecto, 0 conserva el ajuste del punto de carga).                                                        |
| Tarjeta usada para iniciar una carga | idTag enviado cuando Gladys inicia una carga; aparece en el historial del punto de carga.                                                                               |
| Puntos de carga permitidos           | Identificadores autorizados, separados por comas. Vacío: cualquier punto de carga de su red puede conectarse.                                                           |

## Dispositivos

Cada conector es un dispositivo con estas funciones:

| Función                         | Descripción                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| Estado del conector             | Disponible, ocupado, reservado, no disponible o con fallo.                                   |
| Estado de carga                 | Cargando, vehículo conectado, en pausa por el vehículo, en pausa por el cargador, terminada. |
| Carga                           | Encendido/apagado: inicia (remote start) o detiene (remote stop) una carga.                  |
| Vehículo enchufado              | Hay un vehículo conectado al conector.                                                       |
| Potencia de carga               | Potencia instantánea, en kW.                                                                 |
| Corriente de carga              | Corriente de la fase más cargada, en A.                                                      |
| Tensión                         | Tensión, en V.                                                                               |
| Contador de energía             | Contador de energía del conector, en kWh.                                                    |
| Energía de la sesión            | Energía de la carga en curso, o de la última, en kWh.                                        |
| Límite de la corriente de carga | Corriente máxima concedida al vehículo, en A (perfil de carga OCPP).                         |
| Código de error                 | Código de error OCPP del conector (`NoError` cuando todo va bien).                           |

La insignia del dispositivo muestra `local` mientras el punto de carga está conectado, `unreachable` en caso contrario. Los valores que un punto de carga no mide quedan vacíos.

Ideas de escenas: iniciar la carga al comienzo de las horas valle, bajar la corriente cuando la casa consume demasiado, recibir un mensaje al final de la carga o cuando el conector falla.

## Acciones

En la pestaña **Configuración**:

- **Actualizar un punto de carga**: pide al punto de carga que reenvíe su estado y sus medidas.
- **Desbloquear el cable**: libera el cable bloqueado en el conector (si el punto de carga lo permite).
- **Reiniciar un punto de carga**: reinicio suave (termina la carga limpiamente) o completo.

## Escenas y paneles

### Disparadores de escena

En el editor de escenas, los disparadores **EVBox** reaccionan a lo que pasa en un conector. El campo **Conector** limita un disparador a un conector; déjelo vacío para todos. Cada disparador se lanza una vez por cambio, nunca cuando el punto de carga repite un dato.

| Disparador                   | Cuándo                                                                  | Filtros          | Variables de la escena                                                                          |
| ---------------------------- | ----------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------- |
| Carga iniciada               | Empieza una carga (tarjeta, aplicación o Gladys).                       | Conector         | punto de carga, conector, tarjeta (idTag), contador de energía (kWh)                            |
| Carga terminada              | Termina una carga.                                                      | Conector, motivo | punto de carga, conector, energía de la sesión (kWh), duración (min), motivo, tarjeta, contador |
| Estado del conector cambiado | El conector cambia de estado (disponible, cargando, en pausa, avería…). | Conector, estado | punto de carga, conector, estado, estado anterior, código de error                              |
| Vehículo conectado           | Se conecta un vehículo.                                                 | Conector         | punto de carga, conector, estado                                                                |
| Vehículo desconectado        | Se desconecta el vehículo.                                              | Conector         | punto de carga, conector, energía de la última sesión (kWh)                                     |
| Avería del punto de carga    | El conector indica un código de error o el estado «avería».             | Conector         | punto de carga, conector, código de error, estado, detalles, código del fabricante              |
| Punto de carga desconectado  | El punto de carga pierde su conexión con Gladys (una vez por conector). | Conector         | punto de carga, conector                                                                        |
| Punto de carga conectado     | El punto de carga se vuelve a conectar a Gladys (una vez por conector). | Conector         | punto de carga, conector                                                                        |

Los estados y los motivos son los de OCPP 1.6 (`Available`, `Preparing`, `Charging`, `SuspendedEV`, `SuspendedEVSE`, `Finishing`, `Reserved`, `Unavailable`, `Faulted`; motivos `Local`, `Remote`, `EVDisconnected`, `EnergyLimitReached`…).

### Acciones de escena

| Acción                            | Campos                                   | Salidas para el resto de la escena                                                                                      |
| --------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Iniciar la carga                  | Conector, límite de corriente (opcional) | ya estaba cargando, límite de corriente                                                                                 |
| Detener la carga                  | Conector                                 | estaba cargando, energía de la sesión (kWh)                                                                             |
| Ajustar el límite de corriente    | Conector, límite de corriente (A)        | límite aplicado (entre 6 A y la corriente máxima de la configuración)                                                   |
| Leer el estado del punto de carga | Conector                                 | conectado, estado, cargando, vehículo conectado, potencia (kW), energía de la sesión, contador, límite, código de error |
| Actualizar un punto de carga      | Conector                                 | conectado (un punto de carga desconectado no hace fallar la escena)                                                     |
| Desbloquear el cable              | Conector                                 | cable liberado, respuesta OCPP                                                                                          |
| Reiniciar un punto de carga       | Conector, reinicio (suave o completo)    | tipo de reinicio                                                                                                        |

«Leer el estado del punto de carga» da los últimos valores enviados por el punto de carga: añada después una condición sobre sus salidas, por ejemplo iniciar la carga solo si el vehículo está conectado.

### Widget del panel

El widget **Punto de carga EVBox** muestra un conector (elegido en sus ajustes): potencia de carga, energía de la sesión y límite de corriente en directo, la curva de potencia de las últimas 24 horas, la conexión, el estado del conector, el vehículo y el código de error si lo hay. Mientras el punto de carga está conectado, unos botones inician o detienen la carga, desbloquean el cable (tras una confirmación) y actualizan los valores.

## Limitaciones

- Solo OCPP 1.6J (no OCPP 2.0.1), sin TLS ni contraseña: mantenga el punto de carga en su red local y use la lista «Puntos de carga permitidos».
- Se acepta cualquier tarjeta presentada en el punto de carga.
- El nivel de carga del vehículo (SoC) no se muestra: los puntos de carga de corriente alterna no lo conocen.

## Ayuda

¿Una pregunta o un problema? Pregunte en el [foro de la comunidad Gladys](https://community.gladysassistant.com) o abra una issue en el [repositorio de GitHub](https://github.com/prohand/gladys-evbox/issues). Los registros de los dos contenedores (integración y `ocpp`) están en la página de la integración en Gladys.
