#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <Preferences.h>
#include <BLEDevice.h>
#include <BLEUtils.h>
#include <BLEAdvertising.h>

#define PIN_IGNITION    3
#define PIN_BUTTON      4
#define PIN_OLED_SDA    5
#define PIN_OLED_SCL    6
#define PIN_BAT_ADC     0

#define SCREEN_WIDTH    128
#define SCREEN_HEIGHT   64
#define OLED_ADDR       0x3C
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);

#define ENGINE_STOP_TIMEOUT_MS  3000
#define SCREEN_WAKE_TIMEOUT_MS  10000
#define MAX_RPM_BAR             12000
#define DEBOUNCE_IGNITION_US    2500

Preferences prefs;
BLEAdvertising *pAdvertising;

volatile uint32_t pulseCount = 0;
volatile uint32_t lastPulseMicros = 0;

uint32_t totalSeconds = 0;
uint32_t sessionSeconds = 0;
uint16_t currentRpm = 0;
uint16_t maxSessionRpm = 0;
uint8_t  ignitionMode = 1;

bool engineRunning = false;
bool sessionSaved = true;
bool screenActive = true;

uint32_t lastSecondTickMs = 0;
uint32_t lastRpmCalcMs = 0;
uint32_t lastBleAdvMs = 0;
uint32_t screenWakeStartMs = 0;

bool lastBtnState = HIGH;
uint32_t btnPressStartMs = 0;
bool btnLongHandled = false;

void IRAM_ATTR onIgnitionPulse() {
  uint32_t now = micros();
  if (now - lastPulseMicros >= DEBOUNCE_IGNITION_US) {
    pulseCount++;
    lastPulseMicros = now;
  }
}

uint8_t getBatteryPercent() {
  uint32_t mv = analogReadMilliVolts(PIN_BAT_ADC);
  float vBat = (mv / 1000.0f) * 1.303f;
  if (vBat >= 3.35f) return 100;
  if (vBat <= 2.95f) return 0;
  return (uint8_t)(((vBat - 2.95f) / (3.35f - 2.95f)) * 100.0f);
}

void saveToNVS() {
  prefs.begin("endurolog", false);
  prefs.putULong("total_sec", totalSeconds);
  prefs.putUChar("ign_mode", ignitionMode);
  prefs.end();
}

void updateBleAdvertising() {
  uint8_t batPct = getBatteryPercent();
  uint8_t status = engineRunning ? 1 : 0;

  uint8_t mfgData[12];
  mfgData[0] = 0xFF;
  mfgData[1] = 0xFF;
  mfgData[2] = 0x45;
  mfgData[3] = 0x4C;
  mfgData[4] = (uint8_t)(totalSeconds & 0xFF);
  mfgData[5] = (uint8_t)((totalSeconds >> 8) & 0xFF);
  mfgData[6] = (uint8_t)((totalSeconds >> 16) & 0xFF);
  mfgData[7] = (uint8_t)((totalSeconds >> 24) & 0xFF);
  mfgData[8] = (uint8_t)(currentRpm & 0xFF);
  mfgData[9] = (uint8_t)((currentRpm >> 8) & 0xFF);
  mfgData[10] = batPct;
  mfgData[11] = status;

  BLEAdvertisementData advData;
  advData.setFlags(0x06);
  advData.setName("EnduroLog-HM");
  advData.setManufacturerData(std::string((char*)mfgData, 12));

  pAdvertising->stop();
  pAdvertising->setAdvertisementData(advData);
  pAdvertising->start();
}

void renderDisplay() {
  if (!screenActive) {
    display.ssd1306_command(SSD1306_DISPLAYOFF);
    return;
  }
  display.ssd1306_command(SSD1306_DISPLAYON);
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  float hours = totalSeconds / 3600.0f;
  uint8_t batPct = getBatteryPercent();

  if (engineRunning) {
    display.setTextSize(1);
    display.setCursor(0, 0);
    display.print("RPM");
    display.setCursor(86, 0);
    display.print(ignitionMode == 1 ? "1P1R" : "1P2R");
    display.print(" ");
    display.print(batPct);
    display.print("%");

    display.setTextSize(3);
    display.setCursor(0, 12);
    char rpmBuf[8];
    snprintf(rpmBuf, sizeof(rpmBuf), "%5u", currentRpm);
    display.print(rpmBuf);

    display.drawRect(0, 39, 128, 9, SSD1306_WHITE);
    int barWidth = map(constrain(currentRpm, 0, MAX_RPM_BAR), 0, MAX_RPM_BAR, 0, 124);
    if (barWidth > 0) display.fillRect(2, 41, barWidth, 5, SSD1306_WHITE);

    display.setTextSize(1);
    display.setCursor(0, 54);
    display.print(hours, 1);
    display.print(" h");

    uint16_t sessMin = sessionSeconds / 60;
    display.setCursor(74, 54);
    display.print("TRIP:");
    display.print(sessMin);
    display.print("m");
  } else {
    display.setTextSize(1);
    display.setCursor(0, 0);
    display.print("ENDUROLOG BLE");
    display.setCursor(98, 0);
    display.print(batPct);
    display.print("%");

    display.setTextSize(3);
    display.setCursor(0, 16);
    display.print(hours, 1);
    display.setTextSize(2);
    display.print(" h");

    display.drawFastHLine(0, 46, 128, SSD1306_WHITE);
    display.setTextSize(1);
    display.setCursor(0, 53);
    display.print("MAX:");
    display.print(maxSessionRpm);
    display.setCursor(86, 53);
    display.print(ignitionMode == 1 ? "[1P1R]" : "[1P2R]");
  }
  display.display();
}

void setup() {
  setCpuFrequencyMhz(80);
  pinMode(PIN_IGNITION, INPUT);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  analogReadResolution(12);

  prefs.begin("endurolog", true);
  totalSeconds = prefs.getULong("total_sec", 0);
  ignitionMode = prefs.getUChar("ign_mode", 1);
  prefs.end();

  Wire.begin(PIN_OLED_SDA, PIN_OLED_SCL);
  if (display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    display.clearDisplay();
    display.setTextColor(SSD1306_WHITE);
    display.setTextSize(1);
    display.setCursor(20, 28);
    display.print("ENDUROLOG READY");
    display.display();
  }

  attachInterrupt(digitalPinToInterrupt(PIN_IGNITION), onIgnitionPulse, RISING);

  BLEDevice::init("EnduroLog-HM");
  BLEDevice::setPower(ESP_PWR_LVL_N0);
  pAdvertising = BLEDevice::getAdvertising();
  updateBleAdvertising();

  screenWakeStartMs = millis();
  lastSecondTickMs = millis();
  lastRpmCalcMs = millis();
}

void loop() {
  uint32_t nowMs = millis();
  uint32_t nowUs = micros();

  bool btnState = digitalRead(PIN_BUTTON);
  if (btnState == LOW && lastBtnState == HIGH) {
    btnPressStartMs = nowMs;
    btnLongHandled = false;
  } else if (btnState == LOW && !btnLongHandled) {
    if (nowMs - btnPressStartMs >= 3000 && !engineRunning) {
      ignitionMode = (ignitionMode == 1) ? 2 : 1;
      saveToNVS();
      btnLongHandled = true;
      screenActive = true;
      screenWakeStartMs = nowMs;
      renderDisplay();
    }
  } else if (btnState == HIGH && lastBtnState == LOW) {
    if (!btnLongHandled) {
      screenActive = true;
      screenWakeStartMs = nowMs;
      renderDisplay();
    }
  }
  lastBtnState = btnState;

  uint32_t lastPulseAgeUs = nowUs - lastPulseMicros;
  bool hasRecentSpark = (lastPulseMicros > 0) && (lastPulseAgeUs < (ENGINE_STOP_TIMEOUT_MS * 1000UL));

  if (hasRecentSpark) {
    if (!engineRunning) {
      engineRunning = true;
      sessionSaved = false;
      sessionSeconds = 0;
      maxSessionRpm = 0;
      screenActive = true;
    }
  } else {
    if (engineRunning) {
      engineRunning = false;
      currentRpm = 0;
      if (!sessionSaved) {
        saveToNVS();
        sessionSaved = true;
      }
      screenWakeStartMs = nowMs;
      updateBleAdvertising();
    }
  }

  if (nowMs - lastRpmCalcMs >= 250) {
    uint32_t dtMs = nowMs - lastRpmCalcMs;
    noInterrupts();
    uint32_t pulses = pulseCount;
    pulseCount = 0;
    interrupts();

    if (engineRunning && pulses > 0) {
      float pulsesPerSec = (pulses * 1000.0f) / dtMs;
      uint32_t calcRpm = (uint32_t)(pulsesPerSec * 60.0f * ignitionMode);
      currentRpm = (currentRpm == 0) ? calcRpm : (uint16_t)(currentRpm * 0.6f + calcRpm * 0.4f);
      if (currentRpm > maxSessionRpm) maxSessionRpm = currentRpm;
    } else if (!engineRunning) {
      currentRpm = 0;
    }

    if (!engineRunning && screenActive && (nowMs - screenWakeStartMs >= SCREEN_WAKE_TIMEOUT_MS)) {
      screenActive = false;
    }
    renderDisplay();
    lastRpmCalcMs = nowMs;
  }

  if (nowMs - lastSecondTickMs >= 1000) {
    if (engineRunning) {
      totalSeconds++;
      sessionSeconds++;
      if (getBatteryPercent() == 0) saveToNVS();
    }
    lastSecondTickMs = nowMs;
  }

  uint32_t bleInterval = engineRunning ? 1000 : 3000;
  if (nowMs - lastBleAdvMs >= bleInterval) {
    updateBleAdvertising();
    lastBleAdvMs = nowMs;
  }

  delay(20);
}
