# Moisture Sensor Script

This script is meant to be run on a Raspberry Pi, with a capacitive moisture sensor.

## Usage

Once this script is run, it will start a cron job that will run every 30 minutes as follows:

0. Using private key it derives its address, and gets infomation about the connected plant wallet.
1. Get soil moisture sensor reading
2. It will burn an equivalent amount of unit tokens to mark the reading as onchain.
3. It will make a post request for 50ml water supply for $0.1 to post the reading to the connected plant brain.
4. If plant wallet has approved the previous request by activating appropriate pins on the GPIO based on flow rate, it will dispense the quantity of water agreed upon.

## Requires variables

TUMBUH_API_URL=
WALLET_PRIVATE_KEY=
FLOW_RATE_ML_PER_SECOND=
PRICE_PER_ML=
SINGLE_DISPENSE_VOLUME_ML=
