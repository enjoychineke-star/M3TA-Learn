M3taLearn: Modules 1-8 (demo build)

HOW TO RUN
1. Delete any older M3taLearn files you downloaded (for example index_1.html). Old copies run old code.
2. Unzip this folder and keep every file together in the same folder. Do not rename anything.
3. Double-click index.html.
4. Demo sign-in: any email, password M3taLearn!23, then code 123456. The social buttons (Google, Apple, Microsoft, GitHub) sign you in instantly in demo mode.

PAGES
index.html      Onboarding, login, social sign-in, forgot password, 2FA
dashboard.html  Student dashboard (Today's focus, streak, GPA, confidence)
tutor.html      AI Tutor (demo brain: Chain Rule, Integration, Differential Equations, Matrices)
planner.html    Study Planner: AI builds your week (topics, practice questions, revision) and exports it to your calendar
quiz.html       Quizzes: 5-question adaptive quiz. When it ends, AI changes your confidence automatically (there is no slider anywhere)
analytics.html  Analytics: study heatmap, weekly/monthly performance, subject comparison, time spent, weak concepts, growth, GPA forecast
teacher.html    Teacher dashboard: create classes, share a join code, see Class Average, Weak Topic, Strong Topic, topic breakdown and each student
classes.html    My classes (students): enter a code, see exactly what the teacher will see, join, leave any time
admin.html      Admin dashboard: schools, teachers, students, subscriptions, revenue, reports (CSV download), announcements, activity log
module.html      Notes, Flashcards, Community, Settings (each links to the dashboard and the AI Tutor)

DEMO TEACHER
Sign in with an email that starts with "teacher" (for example teacher.okafor@school.edu), password M3taLearn!23, code 123456. That demo shortcut is the only way roles are chosen: in real life your server assigns the role and the browser can never pick it.
The teacher sees a ready-made class, "Year 12 Mathematics" (code MATH-4K7Q), with 24 generated students: Class Average 72%, Weak Topic Probability, Strong Topic Algebra.
To test joining: sign in as a student (any other email), open My classes, enter a code. Sign out, sign in as the teacher, and the student appears with their real quiz results.
Stats are hidden until 3 students have joined, so a teacher can never read one student's score as a "class average".

DEMO ADMIN
Sign in with an email that starts with "admin" (for example admin.nwachukwu@m3tadevs.com), password M3taLearn!23, code 123456. As with teachers, the demo email rule is the only way a role is chosen: your server assigns real roles, and the browser can never pick one.
The demo platform has 12 schools, 52 teachers, 1,640 students and 47 subscriptions (generated). Admins can suspend or re-activate a school, teacher or student, build and download reports, and publish or withdraw announcements. Suspensions and announcements last for the browser tab session.
Publish an announcement as admin, then sign in as a student or teacher (same browser tab): they see it as a banner at the top of their pages and can dismiss it.

GOING LIVE
Edit config.js: set useMock to false and point apiBase / authBase at your API.
Delete the tutor-mock.js script tag from tutor.html, planner-mock.js from planner.html, evaluation-mock.js from quiz.html, dashboard.html, planner.html and analytics.html, and analytics-mock.js from analytics.html.

CONFIDENCE (important)
Confidence is calculated by your server after each quiz. The browser only displays it. Never accept a confidence value from the client.
Endpoints used by quiz.js: GET /quizzes/topics, POST /quizzes {topicId}, POST /quizzes/{id}/answer {questionId, optionId, ms}. The full response shapes are documented above request() in quiz.js.
The dashboard overview may include confidence.deltaLabel (for example "after your last quiz").

ANALYTICS
GET /analytics returns everything the page draws (shape documented above request() in analytics.js). The forecast is calculated by your server, never in the browser.

CLASSES (Module 7)
Delete the classes-mock.js and evaluation-mock.js script tags from teacher.html and classes.html. The shapes are documented at the top of classes-api.js.
GET/POST /teacher/classes, GET /teacher/classes/{id}, POST /teacher/classes/{id}/code, GET /classes, POST /classes/preview {code}, POST /classes/join {code}, DELETE /classes/{id}.
Your server must: enforce the teacher/student role on every endpoint (403); return 404 for a class that belongs to another teacher; give the same 404 for every wrong code; rate-limit code guessing (429); compute the class average, weak and strong topics itself; and only return data for students who joined.
Privacy: students are told before joining that the teacher sees quiz scores, hardest topics and last-studied dates, never AI Tutor chats, notes or flashcards. A teacher can reset a leaked code.

ADMIN (Module 8)
Delete the admin-mock.js script tag from admin.html. Endpoints and response shapes are documented at the top of admin-api.js.
GET /announcements ({ announcements: [{ id, title, body, level }] }, already filtered for the signed-in person) feeds the banner in shell.js.
Your server must: check the admin role on EVERY admin request (403 otherwise); page, search and sort the lists itself (never send every student to the browser); never return student emails or passwords to the admin pages; write an audit entry for every status change, announcement and report export; and cap report size.
Reports are turned into CSV in the browser by csv.js. Cells that start with = + - or @ get a leading apostrophe so a spreadsheet cannot run them as formulas.
Currency: admin-mock.js reports amounts in cents with a currency code; the page formats them with Intl. Change the code your server returns (for example NGN) and the whole page follows.


BACKEND
-------
A real backend lives in ../m3ta-backend (see its README.md). Sign-in, quizzes, dashboard, analytics, study planner, AI tutor, teacher classes and admin are live there;
set useMock to false in config.js to use it. Notes, flashcards and community have no backend yet.
