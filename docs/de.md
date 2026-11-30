# EVBox

Steuern Sie Ihre EVBox-Ladestationen (Elvi, Livo, BusinessLine…) **lokal** aus Gladys über das offene Protokoll OCPP 1.6J: Anschlussstatus, Ladeleistung, Strom, Spannung, Energie, Starten/Stoppen einer Ladung und Ladestrombegrenzung.

Inoffizielle Integration, nicht mit EVBox verbunden.

## Funktionsweise

Eine OCPP-Ladestation verbindet sich mit einem „Zentralsystem“ (Backend), das sie über das Netzwerk erreicht. Diese Integration macht Gladys zu diesem Zentralsystem: Sie startet einen kleinen OCPP-Endpunkt (den Sub-Container `ocpp`, der einen Port in Ihrem Netzwerk veröffentlicht), mit dem sich die Ladestation verbindet. Nichts läuft über das Internet.

> **Wichtig:** Eine OCPP-Ladestation spricht immer nur mit **einem** Zentralsystem. Sobald sie auf Gladys zeigt, ist sie nicht mehr mit der EVBox-Cloud oder dem Backend Ihres Energieversorgers oder Arbeitgebers (Abrechnung, App…) verbunden. Tragen Sie die alte Adresse wieder ein, um dies rückgängig zu machen.

## Voraussetzungen

- Eine EVBox-Ladestation mit **OCPP 1.6J** (OCPP über WebSocket/JSON), wie die aktuellen EVBox-Wallboxen.
- Zugriff auf die OCPP-Einstellungen der Ladestation (Backend-URL), über die EVBox-App oder Ihren Installateur.
- Ladestation und Gladys im selben lokalen Netzwerk (der Endpunkt nutzt `ws://` ohne Verschlüsselung: nicht im Internet freigeben).

## Installation

1. Öffnen Sie in Gladys **Integrationen** und dann den Store der externen Integrationen.
2. Suchen Sie **EVBox** und klicken Sie auf **Installieren**. Der Installationsbildschirm zeigt den Sub-Container `ocpp` und den Port, den er veröffentlicht.
3. Warten Sie, bis die Container gestartet sind: Die Integration erscheint in der Liste.

## Ladestation verbinden

1. Öffnen Sie den Reiter **Konfiguration** der Integration. Der erste Block nennt die genaue Adresse, zum Beispiel `ws://192.168.1.10:41234/EVB-P1234567`: die Adresse von Gladys, der von Gladys gewählte Port des OCPP-Endpunkts und die **Kennung** der Ladestation (meist ihre Seriennummer auf dem Typenschild).
2. Wenn Sie Gladys über Gladys Plus oder einen Reverse Proxy aufrufen, ersetzen Sie den Hostnamen durch die **lokale IP-Adresse** des Gladys-Rechners: Die Ladestation muss ihn in Ihrem Netzwerk erreichen.
3. Tragen Sie diese Adresse als OCPP-Backend-URL der Ladestation ein, Protokoll OCPP 1.6J, und starten Sie sie bei Bedarf neu.
4. Wenige Sekunden später erscheint die Ladestation im Reiter **Erkennung**: Fügen Sie sie hinzu. Eine Ladestation mit zwei Anschlüssen ergibt zwei Geräte (`#1`, `#2`).

## Konfiguration

| Feld                             | Funktion                                                                                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Maximaler Ladestrom              | Höchster Wert der Steuerung „Ladestrombegrenzung“ (6 bis 80 A, Standard 32). Nach Ihrer Installation einstellen. Gilt für danach hinzugefügte Geräte. |
| Messwertintervall                | Wie oft die Ladestation beim Laden ihre Messwerte sendet (Standard 60 s, 0 behält ihre Einstellung).                                                  |
| Ausweis zum Starten einer Ladung | idTag, das Gladys beim Starten einer Ladung sendet; es erscheint im Verlauf der Ladestation.                                                          |
| Zugelassene Ladestationen        | Kennungen, die sich verbinden dürfen, durch Kommas getrennt. Leer: Jede Ladestation im Netzwerk darf sich verbinden.                                  |

## Geräte

Jeder Anschluss ist ein Gerät mit diesen Funktionen:

| Funktion            | Beschreibung                                                                            |
| ------------------- | --------------------------------------------------------------------------------------- |
| Anschlussstatus     | Verfügbar, belegt, reserviert, nicht verfügbar oder gestört.                            |
| Ladezustand         | Lädt, Fahrzeug verbunden, vom Fahrzeug pausiert, von der Ladestation pausiert, beendet. |
| Laden               | Ein/Aus: startet (Remote Start) oder stoppt (Remote Stop) eine Ladung.                  |
| Fahrzeug angesteckt | Ein Fahrzeug ist mit dem Anschluss verbunden.                                           |
| Ladeleistung        | Momentanleistung in kW.                                                                 |
| Ladestrom           | Strom der am stärksten belasteten Phase in A.                                           |
| Spannung            | Spannung in V.                                                                          |
| Energiezähler       | Energiezähler des Anschlusses in kWh.                                                   |
| Energie der Sitzung | Energie der laufenden oder letzten Ladung in kWh.                                       |
| Ladestrombegrenzung | Maximaler Strom für das Fahrzeug in A (OCPP-Ladeprofil).                                |
| Fehlercode          | OCPP-Fehlercode des Anschlusses (`NoError`, wenn alles in Ordnung ist).                 |

Das Abzeichen des Geräts zeigt `local`, solange die Ladestation verbunden ist, sonst `unreachable`. Werte, die eine Ladestation nicht misst, bleiben leer.

Szenen-Ideen: die Ladung zu Beginn des Nachttarifs starten, den Strom senken, wenn das Haus zu viel verbraucht, eine Nachricht am Ende der Ladung oder bei einer Störung erhalten.

## Aktionen

Im Reiter **Konfiguration**:

- **Ladestation aktualisieren**: bittet die Ladestation, Status und Messwerte erneut zu senden.
- **Kabel entriegeln**: gibt ein im Anschluss blockiertes Kabel frei (wenn die Ladestation es unterstützt).
- **Ladestation neu starten**: sanfter Neustart (beendet die Ladung sauber) oder harter Neustart.

## Szenen und Dashboards

### Szenenauslöser

Im Szeneneditor reagieren die **EVBox**-Auslöser auf das, was an einem Anschluss passiert. Das Feld **Anschluss** beschränkt einen Auslöser auf einen Anschluss; leer lassen für alle Anschlüsse. Jeder Auslöser feuert einmal pro Änderung, nie bei einer wiederholten Meldung der Ladestation.

| Auslöser                 | Wann                                                                      | Filter            | Szenenvariablen                                                                        |
| ------------------------ | ------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------- |
| Ladevorgang gestartet    | Ein Ladevorgang beginnt (Ausweis, App oder Gladys).                       | Anschluss         | Ladestation, Anschluss, Ausweis (idTag), Energiezähler (kWh)                           |
| Ladevorgang beendet      | Ein Ladevorgang endet.                                                    | Anschluss, Grund  | Ladestation, Anschluss, Energie der Sitzung (kWh), Dauer (min), Grund, Ausweis, Zähler |
| Anschlussstatus geändert | Der Anschluss ändert seinen Status (verfügbar, lädt, pausiert, Störung…). | Anschluss, Status | Ladestation, Anschluss, Status, vorheriger Status, Fehlercode                          |
| Fahrzeug angesteckt      | Ein Fahrzeug wird angesteckt.                                             | Anschluss         | Ladestation, Anschluss, Status                                                         |
| Fahrzeug abgesteckt      | Das Fahrzeug wird abgesteckt.                                             | Anschluss         | Ladestation, Anschluss, Energie der letzten Sitzung (kWh)                              |
| Störung der Ladestation  | Der Anschluss meldet einen Fehlercode oder den Status „Störung“.          | Anschluss         | Ladestation, Anschluss, Fehlercode, Status, Details, Herstellerfehlercode              |
| Ladestation offline      | Die Ladestation verliert die Verbindung zu Gladys (einmal pro Anschluss). | Anschluss         | Ladestation, Anschluss                                                                 |
| Ladestation online       | Die Ladestation verbindet sich wieder mit Gladys (einmal pro Anschluss).  | Anschluss         | Ladestation, Anschluss                                                                 |

Status und Gründe sind die von OCPP 1.6 (`Available`, `Preparing`, `Charging`, `SuspendedEV`, `SuspendedEVSE`, `Finishing`, `Reserved`, `Unavailable`, `Faulted`; Gründe `Local`, `Remote`, `EVDisconnected`, `EnergyLimitReached`…).

### Szenenaktionen

| Aktion                       | Felder                                | Ausgaben für den Rest der Szene                                                                          |
| ---------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Laden starten                | Anschluss, Stromlimit (optional)      | lud bereits, Stromlimit                                                                                  |
| Laden stoppen                | Anschluss                             | lud gerade, Energie der Sitzung (kWh)                                                                    |
| Stromlimit einstellen        | Anschluss, Stromlimit (A)             | angewendetes Limit (zwischen 6 A und dem maximalen Strom der Konfiguration)                              |
| Status der Ladestation lesen | Anschluss                             | online, Status, lädt, Fahrzeug angesteckt, Leistung (kW), Energie der Sitzung, Zähler, Limit, Fehlercode |
| Ladestation aktualisieren    | Anschluss                             | online (eine Ladestation offline lässt die Szene nicht scheitern)                                        |
| Kabel entriegeln             | Anschluss                             | Kabel freigegeben, OCPP-Antwort                                                                          |
| Ladestation neu starten      | Anschluss, Neustart (sanft oder hart) | Art des Neustarts                                                                                        |

„Status der Ladestation lesen“ liefert die letzten Werte der Ladestation: Setzen Sie danach eine Bedingung auf ihre Ausgaben, z. B. das Laden nur starten, wenn das Fahrzeug angesteckt ist.

### Dashboard-Widget

Das Widget **EVBox-Ladestation** zeigt einen Anschluss (in seinen Einstellungen gewählt): Ladeleistung, Sitzungsenergie und Stromlimit live, die Leistungskurve der letzten 24 Stunden, die Verbindung, den Anschlussstatus, das Fahrzeug und gegebenenfalls den Fehlercode. Solange die Ladestation verbunden ist, starten oder stoppen Tasten das Laden, entriegeln das Kabel (nach Bestätigung) und aktualisieren die Werte.

## Einschränkungen

- Nur OCPP 1.6J (nicht OCPP 2.0.1), ohne TLS und Passwort: Lassen Sie die Ladestation im lokalen Netzwerk und nutzen Sie die Liste „Zugelassene Ladestationen“.
- Jeder an der Ladestation vorgezeigte Ausweis wird akzeptiert.
- Der Ladestand des Fahrzeugs (SoC) wird nicht angezeigt: AC-Ladestationen kennen ihn nicht.

## Hilfe

Eine Frage oder ein Problem? Fragen Sie im [Gladys-Community-Forum](https://community.gladysassistant.com) oder eröffnen Sie ein Issue im [GitHub-Repository](https://github.com/prohand/gladys-evbox/issues). Die Logs beider Container (Integration und `ocpp`) finden Sie auf der Seite der Integration in Gladys.
