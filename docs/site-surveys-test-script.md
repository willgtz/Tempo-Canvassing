# Site Surveys: test script

Run the database checks first. The script rolls itself back, so it leaves nothing behind:

```
supabase db query --linked -f scripts/tests/site-surveys.sql
```

It checks rep visibility, double-booking, one survey per appointment, the tech lockdown, address matching and normalization, and deleted appointments. Every line should print `PASS`, then `ALL SITE SURVEY DB CHECKS PASSED`.

The open-slot math for all three modes, plus the no-same-day rule, is covered by `npm test` (`lib/site-surveys/availability.test.ts`).

Then click through on the preview link.

## Setup
1. Sign in as an admin. Open **Surveys → Settings** (or **Survey Settings** on desktop).
2. Put your own email in **Test inbox** and save. On a preview link, every survey email goes there, with the real recipient shown in the subject.
3. Go to **Reps** and invite the tech (or pick a test account). Set their role to **site survey tech** and save. They get sample hours of Mon–Fri 8–4.

## 1. Tech lockdown
- Sign in as the tech. You land on the survey calendar.
- The bottom bar shows only **Calendar** and **Availability**.
- Type `/leads`, `/appointments`, `/dashboard`, `/admin/hics` and `/admin/dashboard` in the address bar. Each one sends you back to the survey calendar.

## 2. Rep books from the appointment (in the home)
- Sign in as a rep who is the **closer** on an appointment with a **signed HIC**.
- Open that appointment. Under Send HIC there's a **Site Survey** section with **Schedule Site Survey**.
- The picker opens on **tomorrow**, and the earliest slot is highlighted. Today is never offered.
- Tap a slot, then **Confirm survey**. You see a status chip with the date and the 2-hour arrival window.
- Your test inbox gets three emails: customer, rep and tech. The customer one shows the arrival window, the address and Tempo's contact info, and no internal notes.
- On an appointment where the HIC **isn't signed**, the section says "Available once the HIC is signed."
- As the **opener** on that appointment (not the closer), the Site Survey section doesn't show at all.

## 3. Rep visibility
- The rep's **Surveys** tab is the calendar, read-only: no **+**, no Unlinked/Needs review filters, tapping an empty hour does nothing.
- Opening their survey shows **Reschedule** but no **Cancel survey**.
- A different rep's **Surveys** tab doesn't list the survey above.
- Reassign the closer on that appointment (as admin). The new closer now sees the survey, and the old one doesn't.

## 4. Double booking
- With two browsers, as two closers, open the picker on the same day and tap the same slot. Confirm in one, then in the other.
- The second one says "That slot was just taken" and shows fresh slots.

## 5. Tech books any time
- As the tech: **+ New Survey**, type an address, pick a match, then choose **today** at any time using "Or pick any time." It books, with no same-day limit.
- Book another one at the same time. You get "This time overlaps another survey. Book it anyway?" Confirm it.
- Open it: it shows **Tech override** and **Overlaps another survey**, and History shows "tech override".
- Emails go to customer, rep and tech, and the booking shows right away on the rep's appointment and in their Surveys tab.

## 6. Admin
- Admin sees the full calendar, in day, week and month views.
- Booking from an appointment: "Book a time outside availability…" gives a warning, then lets you book. Same-day is still refused.

## 7. Scheduling by address
Use **+ New Survey** as the tech or an admin:
- **One match:** type an appointment's address with different wording ("Street" instead of "St", in caps). It says "Matched one appointment."
- **Several matches:** use an address that has more than one appointment. You get a list to pick from.
- **No match:** use a made-up address. It saves as **Unlinked** with the name, phone and email. It's on the calendar and in the **Unlinked** filter.
- Open the unlinked survey, then **Link to an appointment**, then search and **Link**. The closer now sees it.
- Create an appointment for a lead at an unlinked survey's address. That survey shows up under **Needs review** as "A new appointment matches…", with **Link it** and **Not a match** buttons.

## 8. Statuses, notes, photos
- As the tech, open a survey. Set **Not Home** and add a note, then save. Emails go out as a disposition. **Reschedule** becomes the main button.
- Set **Need Access**: it asks for a reason (Gate/HOA and so on).
- Add a note with a photo. The photo shows as a thumbnail.
- The closer's appointment panel updates without a refresh, showing the status and latest note.
- **History** lists every change, with who made it and when.

## 9. Availability modes
In Survey Settings, switch modes. Already-booked surveys never move.
- **Weekly:** change hours and add a split day. Block time on a day that has a survey: it warns, and if you block anyway, the survey shows **Conflict** (red outline).
- **Open slots:** open a few times on a date. Reps can book only those. "Copy this day to…" works.
- **Template:** set standard times, then turn one off for a date, then turn off a whole day. The rep picker follows.

## 10. Email log
- The detail sheet shows lines like "Email sent to customer, rep, tech — 9:42 AM".
- A survey with no customer email shows "Email to customer not sent: no email on file". **Resend** sends again.
- Turn off customer emails for an event in Settings. The log shows "skipped: turned off in settings".
- Calendar events show a small envelope: green if sent, amber "!" if something wasn't sent.

## 11. Deleted or cancelled appointment
- Set an appointment with a survey to **Cancelled**. The survey goes to **Needs review**.
- Delete an appointment with a survey. The survey is kept, becomes unlinked, and is flagged "appointment was deleted".
