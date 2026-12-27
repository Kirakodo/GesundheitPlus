"""Sending and clearing notifications for the Gesundheit+ integration."""

from __future__ import annotations

from collections.abc import Iterable
from datetime import date, datetime
import logging
from typing import Any

from homeassistant.components import persistent_notification
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from .app_schalter import AppSchalter
from .const import (
    ACTION_SEPARATOR,
    ACTION_SNOOZE,
    ACTION_TAKEN,
    ACTION_TAKEN_LATE,
    DOMAIN,
    MEASUREMENT_CHANNEL,
    NOTIFICATION_CHANNEL,
)
from .metrics import MetricType
from .models import DoseRecord, Medication, OnDemandMedication
from .stoff import stoff

_LOGGER = logging.getLogger(__name__)

# Entity based notify actions: they need a target entity and accept no `data`,
# so they cannot carry the action buttons of the Companion App.
UNSUPPORTED_NOTIFY_SERVICES = frozenset({"send_message", "persistent_notification"})

# Notification texts. They are sent to phones, so they cannot use the
# frontend translation system; the language follows the HA system language.
TEXTS: dict[str, dict[str, str]] = {
    "de": {
        "title": "💊 Zeit für {medication}",
        "message": "{person}, bitte {medication}{dosage} einnehmen (geplant {time}).",
        "repeat": " Erinnerung {count}.",
        "taken": "Eingenommen",
        "snooze": "Später ({minutes} Min.)",
        "escalation_title": "⚠️ {person}: {medication} nicht bestätigt",
        "escalation_message": (
            "{person} hat {medication}{brand} (geplant {time}) nach {count} Erinnerungen "
            "noch nicht als eingenommen bestätigt."
        ),
        "missed_title": "❌ {medication} verpasst",
        "missed_message": "{person} hat {medication}{brand} (geplant {time}) nicht eingenommen.",
        "taken_late": "Doch genommen",
        "limit_title": "⚠️ {medication}: Grenze erreicht",
        "limit_month": (
            "{person} hat {medication}{brand} in diesem Monat an {days} Tagen genommen "
            "(Grenze: {limit} Tage)."
        ),
        "limit_day": "{person} hat {medication}{brand} heute {count}× genommen (Grenze: {limit}×).",
        "question_abgesetzt": "Wird {medication} jetzt abgesetzt?",
        "question_pause": "Wird {medication} jetzt pausiert?",
        "question_dosis": "Gilt für {medication} jetzt die neue Dosis?",
        "question_message": (
            "{brand}Das war ab {date} geplant{plan}. Bis zu deiner Antwort bleibt die Erinnerung unverändert."
        ),
        "yes_abgesetzt": "Ja, absetzen",
        "yes_pause": "Ja, pausieren",
        "yes_dosis": "Ja, umstellen",
        "no": "Nein, weiter wie bisher",
    },
    "en": {
        "title": "💊 Time for {medication}",
        "message": "{person}, please take {medication}{dosage} (scheduled {time}).",
        "repeat": " Reminder {count}.",
        "taken": "Taken",
        "snooze": "Later ({minutes} min)",
        "escalation_title": "⚠️ {person}: {medication} not confirmed",
        "escalation_message": (
            "{person} has not confirmed {medication}{brand} (scheduled {time}) after {count} reminders."
        ),
        "missed_title": "❌ {medication} missed",
        "missed_message": "{person} did not take {medication}{brand} (scheduled {time}).",
        "taken_late": "Taken after all",
        "limit_title": "⚠️ {medication}: limit reached",
        "limit_month": (
            "{person} took {medication}{brand} on {days} days this month (limit: {limit} days)."
        ),
        "limit_day": "{person} took {medication}{brand} {count}× today (limit: {limit}×).",
        "question_abgesetzt": "Stop {medication} now?",
        "question_pause": "Pause {medication} now?",
        "question_dosis": "Does the new dose of {medication} apply now?",
        "question_message": "{brand}This was planned from {date}{plan}. Reminders stay as they are until you answer.",
        "yes_abgesetzt": "Yes, stop",
        "yes_pause": "Yes, pause",
        "yes_dosis": "Yes, change it",
        "no": "No, keep as it is",
    },
}


def action_id(action: str, dose_id: str) -> str:
    """Build the action identifier sent to the Companion App."""
    return f"{action}{ACTION_SEPARATOR}{dose_id}"


def parse_action(value: str) -> tuple[str, str] | None:
    """Split an action identifier into (action, dose_id)."""
    action, sep, dose_id = value.partition(ACTION_SEPARATOR)
    if not sep or action not in (ACTION_TAKEN, ACTION_SNOOZE, ACTION_TAKEN_LATE) or not dose_id:
        return None
    return action, dose_id


def expand_service(hass: HomeAssistant, service: str) -> list[str]:
    """Resolve "mobile_app_phone*" to every app connection of that phone.

    A phone with several app connections (e.g. app and watch profile) changes
    the end of its service name, the beginning stays the same.
    """
    if not service.endswith("*"):
        return [service] if hass.services.has_service("notify", service) else []
    prefix = service.rstrip("*")
    return sorted(
        s
        for s in hass.services.async_services_for_domain("notify")
        if prefix and s.startswith(prefix) and s not in UNSUPPORTED_NOTIFY_SERVICES
    )


class Notifier:
    """Send reminders for one person."""

    def __init__(
        self, hass: HomeAssistant, person: str, app: AppSchalter | None = None, entry_id: str = ""
    ) -> None:
        """Initialize the notifier; `app` can hold back messages to the person's phones."""
        self.hass = hass
        self.person = person
        self.app = app
        self.entry_id = entry_id

    def _brand(self, name: str, on_demand: bool = False) -> str:
        """Active ingredient and brand name next to the name of the medication."""
        return stoff(self.hass, self.entry_id, name, on_demand)["zusatz"]

    def _texts(self) -> dict[str, str]:
        language = (self.hass.config.language or "en").split("-")[0]
        return TEXTS.get(language, TEXTS["en"])

    def _format(self, key: str, record: DoseRecord, med: Medication, **extra: Any) -> str:
        brand = self._brand(med.name)
        details = ", ".join(x for x in (brand, med.dosage) if x)
        return self._texts()[key].format(
            person=self.person,
            medication=med.name,
            brand=f" ({brand})" if brand else "",
            dosage=f" ({details})" if details else "",
            time=dt_util.as_local(record.scheduled).strftime("%H:%M"),
            **extra,
        )

    @staticmethod
    def tag(record: DoseRecord) -> str:
        """Notification tag, so repeated reminders replace each other."""
        return f"{DOMAIN}_{record.id}"

    async def _async_notify(
        self,
        services: Iterable[str],
        title: str,
        message: str,
        data: dict[str, Any],
        *,
        always: bool = False,
    ) -> None:
        always = always or self.app is None or message == "clear_notification"
        for service in services:
            service = service.removeprefix("notify.")
            if service in UNSUPPORTED_NOTIFY_SERVICES:
                _LOGGER.warning(
                    "notify.%s cannot deliver push notifications with buttons; "
                    "select a notify.mobile_app_… service instead",
                    service,
                )
                continue
            if not always and not self.app.erlaubt(service):
                continue
            targets = expand_service(self.hass, service)
            if not targets:
                _LOGGER.warning("Notify service notify.%s does not exist", service)
            for target in targets:
                try:
                    await self.hass.services.async_call(
                        "notify",
                        target,
                        {"title": title, "message": message, "data": data},
                        blocking=True,
                    )
                except (HomeAssistantError, ValueError) as err:
                    _LOGGER.warning("Sending notification via notify.%s failed: %s", target, err)

    async def async_send_limit_warning(
        self,
        services: list[str],
        med: OnDemandMedication,
        *,
        monthly: bool,
        count: int,
        limit: int,
        persistent: bool,
    ) -> None:
        """Warn that an on-demand medication reached its monthly or daily limit."""
        texts = self._texts()
        title = texts["limit_title"].format(medication=med.name)
        brand = self._brand(med.name, True)
        message = texts["limit_month" if monthly else "limit_day"].format(
            person=self.person,
            medication=med.name,
            brand=f" ({brand})" if brand else "",
            days=count,
            count=count,
            limit=limit,
        )
        tag = f"{DOMAIN}_{med.id}_limit"
        await self._async_notify(
            services, title, message, {"tag": tag, "channel": NOTIFICATION_CHANNEL}
        )
        if persistent:
            persistent_notification.async_create(
                self.hass, message, title=title, notification_id=tag
            )

    async def async_send_dose_question(
        self, services: list[str], name: str, phase: dict[str, Any], *, actions: tuple[str, str]
    ) -> None:
        """Ask on the planned day; nothing changes without an answer."""
        texts, art = self._texts(), phase["art"]
        plan = ", ".join(f"{g['zeit']} {g['dosis']}" for g in phase["gaben"])
        day = date.fromisoformat(phase["ab"])
        await self._async_notify(
            services,
            texts[f"question_{art}"].format(medication=name),
            texts["question_message"].format(
                brand=f"{brand}. " if (brand := self._brand(name)) else "",
                date=day.strftime("%d.%m." if texts is TEXTS["de"] else "%b %d"), plan=f" ({plan})" if plan else ""
            ),
            {
                "tag": f"{DOMAIN}_{phase['id']}_question",
                "group": DOMAIN,
                "channel": NOTIFICATION_CHANNEL,
                "sticky": "true",
                "actions": [
                    {"action": actions[0], "title": texts[f"yes_{art}"]},
                    {"action": actions[1], "title": texts["no"]},
                ],
            },
        )

    async def async_clear_dose_question(self, services: list[str], phase_id: str) -> None:
        """Remove the question once it is answered."""
        await self._async_notify(
            services, "", "clear_notification", {"tag": f"{DOMAIN}_{phase_id}_question"}
        )

    async def async_send_reminder(
        self,
        services: list[str],
        record: DoseRecord,
        med: Medication,
        *,
        snooze_minutes: int,
        time_sensitive: bool,
        persistent: bool,
    ) -> None:
        """Send an actionable reminder to the person's phones."""
        texts = self._texts()
        title = self._format("title", record, med)
        message = self._format("message", record, med)
        if record.reminders_sent > 1:
            message += texts["repeat"].format(count=record.reminders_sent)

        data: dict[str, Any] = {
            "tag": self.tag(record),
            "group": DOMAIN,
            "actions": [
                {"action": action_id(ACTION_TAKEN, record.id), "title": texts["taken"]},
                {
                    "action": action_id(ACTION_SNOOZE, record.id),
                    "title": texts["snooze"].format(minutes=snooze_minutes),
                },
            ],
            # Android
            "channel": NOTIFICATION_CHANNEL,
            "importance": "high",
            "priority": "high",
            "ttl": 0,
            "sticky": "true",
        }
        if time_sensitive:
            # iOS: break through Focus modes
            data["push"] = {"interruption-level": "time-sensitive"}

        await self._async_notify(services, title, message, data)

        if persistent:
            persistent_notification.async_create(
                self.hass, message, title=title, notification_id=self.tag(record)
            )

    async def async_send_escalation(
        self, services: list[str], record: DoseRecord, med: Medication
    ) -> None:
        """Inform the escalation contact(s)."""
        await self._async_notify(
            services,
            self._format("escalation_title", record, med),
            self._format("escalation_message", record, med, count=record.reminders_sent),
            {"tag": f"{self.tag(record)}_escalation", "group": DOMAIN},
            always=True,
        )

    async def async_send_missed(
        self, services: list[str], record: DoseRecord, med: Medication
    ) -> None:
        """Inform about a missed dose; "Taken after all" logs it at the scheduled time."""
        await self._async_notify(
            services,
            self._format("missed_title", record, med),
            self._format("missed_message", record, med),
            {
                "tag": f"{self.tag(record)}_missed",
                "group": DOMAIN,
                "actions": [
                    {
                        "action": action_id(ACTION_TAKEN_LATE, record.id),
                        "title": self._texts()["taken_late"],
                    }
                ],
            },
        )

    async def async_clear_missed(self, services: list[str], record: DoseRecord) -> None:
        """Remove the missed-dose message once the dose was corrected."""
        await self._async_notify(
            services, "", "clear_notification", {"tag": f"{self.tag(record)}_missed"}
        )

    async def async_clear(
        self, services: list[str], record: DoseRecord, escalation_services: list[str]
    ) -> None:
        """Remove the reminder from all phones (and the frontend)."""
        await self._async_notify(services, "", "clear_notification", {"tag": self.tag(record)})
        if record.escalated and escalation_services:
            await self._async_notify(
                escalation_services,
                "",
                "clear_notification",
                {"tag": f"{self.tag(record)}_escalation"},
            )
        persistent_notification.async_dismiss(self.hass, self.tag(record))


# ---------------------------------------------------------------- measurements

MEASUREMENT_TEXTS: dict[str, dict[str, str]] = {
    "de": {
        "title_weight": "⚖️ Zeit für die Waage",
        "title_waist": "📏 Bauchumfang messen",
        "title_blood_pressure": "🩺 Blutdruck messen",
        "title": "📋 Zeit zum Messen",
        "message": "{person}, bitte trage deinen heutigen Wert ein.",
        "last": " Letzter Wert: {value} {unit} ({date}).",
        "repeat": " (Erinnerung)",
    },
    "en": {
        "title_weight": "⚖️ Time to step on the scale",
        "title_waist": "📏 Time to measure your waist",
        "title_blood_pressure": "🩺 Time to measure your blood pressure",
        "title": "📋 Time to measure",
        "message": "{person}, please enter today's value.",
        "last": " Last value: {value} {unit} ({date}).",
        "repeat": " (reminder)",
    },
}

DATE_FORMATS = {"de": "%d.%m.", "en": "%b %d"}


class MeasurementNotifier(Notifier):
    """Remind a person to enter a measurement; tapping opens the dashboard."""

    def __init__(self, hass: HomeAssistant, person: str, entry_id: str) -> None:
        """Initialize."""
        super().__init__(hass, person)
        self.entry_id = entry_id

    def _language(self) -> str:
        language = (self.hass.config.language or "en").split("-")[0]
        return language if language in MEASUREMENT_TEXTS else "en"

    def measurement_tag(self, metric: str) -> str:
        """Notification tag, so a repeat replaces the first reminder."""
        return f"{DOMAIN}_{self.entry_id}_{metric}"

    def measurement_texts(
        self,
        metric: MetricType,
        last: str | None,
        last_measured: datetime | None,
        count: int,
    ) -> tuple[str, str]:
        """Title and message of a measurement reminder; `last` is e.g. '81.2' or '128/82'."""
        lang = self._language()
        texts = MEASUREMENT_TEXTS[lang]
        title = texts.get(f"title_{metric.key}", texts["title"])
        message = texts["message"].format(person=self.person)
        if last is not None and last_measured is not None:
            message += texts["last"].format(
                value=last.replace(".", ",") if lang == "de" else last,
                unit=metric.main.unit,
                date=dt_util.as_local(last_measured).strftime(DATE_FORMATS[lang]),
            )
        if count > 1:
            title += texts["repeat"]
        return title, message

    async def async_send_measurement_reminder(
        self,
        services: list[str],
        metric: MetricType,
        *,
        last: str | None,
        last_measured: datetime | None,
        count: int,
        url: str,
        persistent: bool,
    ) -> None:
        """Send the reminder to the person's phones."""
        title, message = self.measurement_texts(metric, last, last_measured, count)
        data: dict[str, Any] = {
            "tag": self.measurement_tag(metric.key),
            "group": f"{DOMAIN}_measurements",
            "url": url,  # iOS
            "clickAction": url,  # Android
            "channel": MEASUREMENT_CHANNEL,
        }
        await self._async_notify(services, title, message, data)
        if persistent:
            persistent_notification.async_create(
                self.hass,
                f"{message}\n\n[→ Dashboard]({url})",
                title=title,
                notification_id=self.measurement_tag(metric.key),
            )

    async def async_clear_measurement(self, services: list[str], metric: str) -> None:
        """Remove the reminder from all phones and the frontend."""
        tag = self.measurement_tag(metric)
        await self._async_notify(services, "", "clear_notification", {"tag": tag})
        persistent_notification.async_dismiss(self.hass, tag)
