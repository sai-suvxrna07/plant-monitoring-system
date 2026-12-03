# ESP8266 Firmware

Arduino C++ firmware for a NodeMCU ESP8266 (ESP-12E) that reads an analog soil moisture sensor and an LDR light divider, drives a local dry-soil indicator LED, and publishes JSON telemetry over MQTT using `ESP8266WiFi` and `PubSubClient`.

## Wiring

The ESP8266 only has one analog input (`A0`, 0–3.3 V on a NodeMCU board). To read both sensors without an external ADC, each sensor is powered briefly from its own GPIO pin (`D1` or `D2`) and isolated on `A0` with a `1N4148` diode. Power-switching the soil probe also avoids leaving constant DC across the probe, which corrodes resistive forks quickly.

| Component | NodeMCU Pin | Notes |
| --- | --- | --- |
| Soil moisture sensor `VCC` | `D1` (GPIO5) | Switched on for ~80 ms per sample |
| Soil moisture sensor `GND` | `GND` | Common ground |
| Soil moisture sensor `AO` | `1N4148` anode -> cathode to `A0` | Diode prevents back-feeding while idle |
| LDR (photoresistor) leg 1 | `D2` (GPIO4) | Switched on for ~80 ms per sample |
| LDR leg 2 + `10 kΩ` resistor | `1N4148` anode -> cathode to `A0` | Other end of `10 kΩ` goes to `GND` |
| Bleed resistor (`100 kΩ`) | `A0` to `GND` | Keeps `A0` discharged between channels |
| Dry-soil alert LED (+) | `D5` (GPIO14) via `220 Ω` resistor | Lights up when `soil_pct < SOIL_DRY_PCT_THRESHOLD` |
| Dry-soil alert LED (-) | `GND` | Common ground |

If you only wire the soil sensor at first, connect its `AO` directly to `A0` and `VCC` to `D1` (or `3.3V`) while testing.

## Configuration

Copy the template header and add your local Wi-Fi and Mosquitto credentials:

```bash
cp firmware/include/config.h.example firmware/include/config.h
```

`firmware/include/config.h` is ignored by git so credentials are never committed.

Calibrate `SOIL_DRY_RAW` and `SOIL_WET_RAW` using the Serial Monitor at `115200` baud:

1. Hold the probe in dry soil (or air) and note `soil_raw` -> set `SOIL_DRY_RAW`.
2. Insert the probe into freshly watered soil and note `soil_raw` -> set `SOIL_WET_RAW`.
3. Adjust `SOIL_DRY_PCT_THRESHOLD` for the plant you are monitoring (default `35.0f`).

Note on light readings: an LDR + fixed resistor is not a lab lux meter. `light_lux` is a rough indoor estimate mapped from `light_raw`; the raw ADC value is always published alongside it.

## Telemetry Payload

Published to `MQTT_TOPIC` (default `plant/bench/telemetry`) every 5 seconds with the MQTT retain flag enabled so a newly opened dashboard receives the last reading right away:

```json
{
  "plant": "Bench fern",
  "soil_pct": 48.2,
  "soil_raw": 542,
  "light_lux": 420,
  "light_raw": 618,
  "dry_alert": false,
  "uptime_s": 184,
  "rssi_dbm": -58
}
```

## Flashing

### Option A: PlatformIO (recommended)

```bash
cd firmware
pio run -t upload
pio device monitor
```

### Option B: Arduino IDE

1. Install the **ESP8266** board package in **Tools -> Board -> Boards Manager** (board URL: `http://arduino.esp8266.com/stable/package_esp8266com_index.json`).
2. Select **NodeMCU 1.0 (ESP-12E Module)** and your USB serial port.
3. Install **PubSubClient** by Nick O'Leary via **Library Manager**.
4. Create a sketch folder named `plant_monitor`, copy `firmware/src/main.cpp` to `plant_monitor/plant_monitor.ino`, and copy your filled-in `firmware/include/config.h` to `plant_monitor/config.h`.
5. Click **Upload** and open **Serial Monitor** at `115200` baud.
