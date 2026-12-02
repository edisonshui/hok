# Installing Hok

Hok (學) is Cantonese for "learn". It used to be called Obsidian Learning.

Hok is a tutor app. You tell it what you want to learn. It figures out what you already know, makes a plan, teaches you one step at a time, and quizzes you on old topics later so they stick. It runs on your own Claude or ChatGPT account, and everything it saves stays in a folder on your computer.

You need a paid plan for one of them: Claude Pro or Max, or ChatGPT Plus or Pro. Hok installs everything else itself.

So far Hok has been tested on Macs with Apple chips, including a brand-new Mac with nothing else installed. The Intel Mac, Windows and Linux versions have only passed automatic tests, not a real computer. If you try one, please tell me how it went, even if it just worked.

## Step 1: Download and open Hok

Download the file for your computer from the **Assets** list at the bottom of the [latest release page](https://github.com/edisonshui/hok/releases/latest). Mac: the `.dmg`. Windows: the `.exe`. Linux: the `.deb` or `.AppImage`. Skip the Mac `.zip`, which is what in-app updates use.

Your computer will warn you the first time you open Hok. That's because I haven't paid Apple or Microsoft to verify it, not because anything is wrong. Here's how to get past the warning.

**Mac** (the `.dmg` file, which works on both Apple and Intel chips)

1. Open the `.dmg` file and drag Hok into your Applications folder.
2. Open Hok. Your Mac says it can't check the app. Click **Done**.

   <img src="https://raw.githubusercontent.com/edisonshui/hok/main/app/install-pictures/mac-warning.png" width="420" alt="Hok Not Opened warning with a Done button">
3. Open System Settings and go to Privacy & Security. Scroll down to Security, click **Open Anyway** next to Hok, and confirm.

   <img src="https://raw.githubusercontent.com/edisonshui/hok/main/app/install-pictures/mac-open-anyway.png" width="520" alt="Privacy and Security, with Open Anyway next to Hok was blocked">
4. Open Hok again. From now on it opens normally.

**Windows** (the `.exe` file)

1. Run the installer. If Windows says it protected your PC, click **More info**, then **Run anyway**.
2. Open Hok from the Start menu.

**Linux** (the `.deb` or `.AppImage` file)

- On Debian or Ubuntu, run `sudo apt install ./Hok-*.deb`, then open Hok from your apps.
- On anything else, run `chmod +x Hok-*.AppImage`, then open the file. If it won't start, run `sudo apt install libfuse2` (on Ubuntu 24.04, it's `libfuse2t64` instead) and try again.
- Hok on Linux uses your computer's own Python 3. You almost certainly have it. If not, run `sudo apt install python3`.

## Step 2: Set it up

It takes about 2 minutes.

1. Pick your tutor: **Claude**, **ChatGPT**, or both. Then click **Continue**.

   <img src="https://raw.githubusercontent.com/edisonshui/hok/main/app/install-pictures/1-pick-tutor.png" width="480" alt="Welcome to Hok, with Claude and ChatGPT to pick from">
2. Hok installs your tutor. While it does, pick a wallpaper (on a Mac) and a stone, which tints Hok's glass and the fox. You can change both later in Settings.
3. Hok makes your learning folder, called *Hok*, in Documents.
4. Your browser opens. Sign in to Claude or ChatGPT there, then come back to Hok. If you picked both, the second sign-in opens after the first.
5. On the welcome screen, click **Start your first lesson** and tell your tutor what you want to learn and why, like "How vaccines work, for Friday's bio exam". The tutor asks you a few questions and then makes a plan.

   <img src="https://raw.githubusercontent.com/edisonshui/hok/main/app/install-pictures/2-welcome.png" width="480" alt="Welcome screen with a Start your first lesson button">

   After that, Home is where you start anything new.

   <img src="https://raw.githubusercontent.com/edisonshui/hok/main/app/install-pictures/3-home.png" width="480" alt="Home, asking what do you want to learn">

Already have a learning folder? Click **Open a vault I have** on the first screen instead.

## Cost and privacy

- Hok is free. The tutor uses your own Claude or ChatGPT plan, the same as if you used it directly.
- Your subjects, plans and progress are saved as files in your learning folder. The only thing sent anywhere is your conversation with the tutor, which goes to Claude or ChatGPT like any other chat.
- Hok installs Claude and ChatGPT with their makers' own installers, the same ones their websites give you.
- On a Mac, if you pick a moving wallpaper you don't already have, it downloads once from Apple.
- You can talk instead of typing by pressing the microphone next to any text box. Your voice is turned into text on your own computer and never leaves it. The first time, Hok downloads the speech model (80 to 140 MB) and your computer asks if Hok can use the microphone. You can delete the model in Settings > Dictation.

## Updating

When a new version is out, a small round arrow shows up next to **Settings** at the bottom of the sidebar.

- On a Mac, click it. Hok downloads the update and restarts. Your learning folder and settings stay the same.
- On Windows and Linux, clicking it opens the download page. Download the new file and install it over the old one.

If you have version 0.1.0 (back when it was called Flash), you'll need to install the new version by hand once. After that, updates come through the arrow.

## If something goes wrong

- **A setup step shows a red mark.** It says what went wrong. Click **Try again**, and Hok picks up where it stopped.
- **The sign-in page closed, or never opened.** Click **Open again** next to the sign-in step.
- **The tutor seems stuck.** Click the box icon at the top of the window to see what the tutor is doing.
- **Something else.** [Open an issue](https://github.com/edisonshui/hok/issues) and say what kind of computer you're on.
