# Happy Home Field Service

The job-management app for Happy Home Appliance Repairs (Pty) Ltd, a SMEG-authorised domestic appliance repair business in Cape Town. It tracks repair work from booking to completion, gets technicians to customers, and keeps customers, payers and partners informed.

## Language

Code uses the bold names below. Where a screen uses another word, the entry says which.

### Work

**Job**:
One repair of one appliance for one **Customer**, at one address, from the first contact until it is closed. Every **Job** is either a **Warranty Job** or a **Private Job**.
_Avoid_: Ticket, work order, case

**Warranty Job**:
A **Job** covered by SMEG's manufacturer warranty, paid by SMEG through the monthly **Warranty Claim** rather than by invoice. When finished, it waits in "To submit to SMEG" until it is in the claim (ADR 0008).
_Avoid_: Guarantee job, in-warranty

**Private Job**:
A **Job** not covered by SMEG warranty, invoiced to its **Payer**.
_Avoid_: Out-of-warranty job, COD job, cash job

**Status**:
Where a **Job** stands. There are seven, in this order: To book, In progress, To check, Waiting for approval, Waiting for parts, To submit to SMEG, Closed (ADR 0011).
_Avoid_: Stage, phase

**Label**:
A second fact beside the **Status**. There are three: "Waiting for fee" on a **Job** in To book, "In the workshop" while the appliance is there, and "Look at the report" when a **Visit report** came in after the Office had changed the **Visit** (ADR 0019).
_Avoid_: Tag, flag, sub-status

**Closing reason**:
Why a **Job** closed: Repaired, Client declined, Can't be repaired, or Cancelled.
_Avoid_: Outcome, result

**Visit**:
A single trip by a **Technician** to the **Customer** as part of a **Job**. A **Job** has one or more **Visits** (e.g. diagnosis, then a return visit to fit parts). It has a day and a place in the **Technician**'s driving order, and no time (ADR 0007). It is **Planned** until its report is in, and then **Done**. A **Job** has one planned **Visit** at a time. A **Visit** after a done one is a **return visit**.
_Avoid_: Call-out, appointment, booking

**Visit report**:
What the **Technician** fills in at the end of a **Visit**: its **Result**, what was wrong and what they did, the model and serial number, and the parts that are needed. The **Office** can fill it in or correct it too.
_Avoid_: Close-out (only in code), job card, service report (that is the one from Bigin)

**Result**:
How a **Visit** ended: Finished, Parts needed, Taken to the workshop, Nobody home, or Can't be repaired. It moves the **Job** along.
_Avoid_: Outcome

**Part**:
Something that a **Job** needs for the repair. Each one is Needed, Quoted, Approved, Ordered, Arrived or Fitted, in that order (ADR 0025). The **Technician** lists it in the **Visit report** and the **Office** moves it along. It is Fitted when a **Visit** ends as Finished.
_Avoid_: Spare, order line

**Wrong part**:
A part that arrived and turned out to be the wrong one. The **Technician** says so in the **Visit report**, or the **Office** on the **Job**, and the part is Needed again. It keeps a short note, and how often this happened.

**Seen before**:
The other **Jobs** for the same appliance, found by its serial number (ADR 0027). A **Technician** reads them without the client.
_Avoid_: Appliance history, repeat job

**Quote**:
The priced proposal for a **Private Job**, which the **Payer** must approve before parts are ordered. Made by hand in Zoho Books (ADR 0009).
_Avoid_: Estimate, proposal

**Fee before the visit**:
The assessment fee that has to be paid before the first **Visit** is booked. Only for a **Job** that the client pays for: partner jobs and **Warranty Jobs** are booked straight away. Until it is marked as paid, the **Job** has the **Label** "Waiting for fee".
_Avoid_: Call-out fee, deposit

**To-do**:
Something one person has to do, with an optional date and an optional **Job**. A **Technician** can open that **Job** until it is ticked off.
_Avoid_: Task, reminder

**Assigned to**:
The one person who looks after a **Job**. A **Technician** sees it while it is open, also without a **Visit**.
_Avoid_: Job owner, responsible

**Gate code**:
What the **Technician** needs to get in at the address. Wiped when the **Job** closes, and never put in a **Client message**.
_Avoid_: Access code, security code

### Photos

A photo belongs to a **Job** and says what is on it: rating plate, release form, fault or appliance.

**Rating plate photo**:
The photo of the label with the appliance's model and serial number. It has its own place at the top of a **Job**.
_Avoid_: Serial photo, sticker photo

**Release form photo**:
The photo of the signed release form that some **Partners** ask for. It has its own place at the top of a **Job**, shown only for those partners.
_Avoid_: Sign-off, job card

### People and organisations

**Business**:
A company that uses the app, with its own people, contacts, jobs, pick-lists and settings. No business sees another's (ADR 0010). Today there is one.
_Avoid_: Tenant, account, organisation

**Contact**:
Any person or organisation the business deals with. A **Contact** can play the role of **Customer** or **Payer** on a **Job**. A **Partner** is not a **Contact**. On screen, an organisation is a "Company". A person can belong to a company, or stand alone. Two that are the same person can be merged by the owner, and one with a **Job** or a message can't be deleted (ADR 0024). One that was copied from Bigin is changed in Bigin until the switch (ADR 0015).
_Avoid_: Client, account

**Customer**:
The person at the address where the appliance is, who we deal with on site. Often the owner, but may be a tenant. On screen: "At the address".
_Avoid_: Client, end user, occupant

**Payer**:
The **Contact** who gets the quote and the invoice. On screen: "Billing contact". Defaults to the **Customer**, but may be a property owner, or a managing agent.
_Avoid_: Bill-to, account holder, debtor

**Partner**:
An organisation that sends us work (e.g. SMEG, Hirschs, Azoza). The owner keeps the list in the settings (ADR 0012). A **Job** has at most one **Partner**, and a **Warranty Job** always has one that joins the monthly claim. On screen, a **Job** without one says "None, came direct".
_Avoid_: Referrer, dealer

**Owner**:
An **Office** person who can also change the **Settings** and the **Users**. There is always at least one (ADR 0013).
_Avoid_: Admin, administrator, superuser

**User**:
A person with a login: **Owner**, **Office** or **Technician**. Switched off when they leave, never deleted.
_Avoid_: Account, member

**Technician**:
A Happy Home employee who carries out **Visits**. Sees their own **Visits** and the history of those **Jobs**, and nothing else.
_Avoid_: Tech, engineer, field agent

**Office**:
The Happy Home staff who create **Jobs**, schedule **Visits**, and deal with **Partners**, mostly from a desktop.
_Avoid_: Dispatcher, back office

### Leads and references

**Lead Channel**:
How a **Job** reached us, such as Website or Repeat. No longer asked on screen, so new **Jobs** leave it empty.
_Avoid_: Lead source, referral type

**Payer Reference**:
The **Payer's** own number for the **Job** (work order or PO number), quoted on the invoice. Required before invoicing when the **Payer** is an organisation.
_Avoid_: PO, order number

**Partner Reference**:
The **Partner's** own number for the **Job** (e.g. a SMEG ticket). On screen: "Partner number".
_Avoid_: Partner ticket, external ID

### Money

**Warranty Claim**:
The monthly claim to SMEG for the finished **Warranty Jobs**. Made outside the app.
_Avoid_: SMEG invoice, claim form, coversheet

### Communication

**Client message**:
A ready-written message about a **Job** that a person checks and sends from their own WhatsApp. There are seven, from "Job received" to "Job finished" (#41). The **Job** keeps a note that it was "opened in WhatsApp" (#42), which doesn't say that it was sent.
_Avoid_: Notification, template
