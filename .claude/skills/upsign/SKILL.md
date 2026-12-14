---
name: upsign
description: Run the MoboMovies sign-up script with an email address. Usage: /upsign you@example.com
user_invocable: true
---

# MoboMovies Sign-Up

Run the MoboMovies sign-up script on the server.

## Usage

The user provides an email address as the argument: `/upsign you@example.com`

## Steps

1. Extract the email address from the user's argument.
2. If no email is provided, ask the user for one.
3. Run the sign-up script on the server using Remote Control or the user's device:

```
cd /opt/parsstream && sudo node scripts/mobo-signup.js <email>
```

4. Report the output to the user.

## Notes

- The script generates a random password and saves it to `/etc/parsstream.env`. The password is never shown.
- The user must click the confirmation email MoboMovies sends.
- If `--replace` is needed (account already exists), ask the user before adding it.
