
# ![](/icons/icon-32.png) VeloPulse - Cycling Dashboard 



This is a vibe-coded application that mimics the functionalities of Strava pro plans, with analysis of segments, power estimation and heart rate monitor. 
The application is for now focused only on cycling activities, so the statistics and functionalities are useful mainly for this type of sport.

## Main Functionalities

- 🗺️Upload the **gpx** trace of your bike ride to see the analysis of the activity
- 📍Interactive map to visualize the route and manually detect the segments using adjustable sliders on the user interface
- ⌚Compare the time for the same segment in different activities, looking at the difference in speed and climbing time between each run
- 🏔️Auto-detect climbs using that have a gradient greater than 5% and save them as segments
- 🔋Estimate power released and see on the route the power zone of your effort - to estimate the power produced during your ride, make sure to adjust the variables used to estimate the power, such as the bodyweight, the bike weight, the aerodynamics drag coefficient, rolling resistance, and drivetrain efficiency. These settings can be modified in the *🛠️settings* page.

Other functionalities are on the app and will be implemented in the near future. Feel free to suggest them or implement them by yourself. 

### Preview
**Dashboard** and main page to display the statistics of the activities uploaded.

![Dashboard page](/assets/images/dashboard-screen.png)

**Analysis** of an activity, with summary of the main metrics - distance, elevation, time, speed, power - interactive manual segment saving, interactive charts, km splits, power zones, and other features.

![Analysis page](/assets/images/activity-zoom-screen.png)

**Segment** analysis with comparison from different activities.

![Segment page](/assets/images/segment-screen.png)

 
### Mobile Version
📱The application can also be used on mobile devices, with a dedicated layoutt and formatting to fit narrower and smaller screens. All functionalities remain the same, although some refinements regarding the UI has to be made.

| Dashboard | Activity | Segment |
| :--------- | :--------- | :--------- | 
| ![](/assets/images/dashboard-phone.png) |![](/assets/images/activity-phone.png) | ![](/assets/images/segment-phone.png) |  


Right now, the **APK** is not provided and it has to be created from scratch.


## Test it

### Requirements
- Python 3+
or any between
- npx
- php

As of right now, the application is just a static html page with javascript functions css styling. Note that the data is available only on-device, and will not be persistent across different ones. <br> To try this application on your machine, simply clone the repository on your computer pasting this command in the terminal

```
git clone https://github.com/adb-coding/cycling-stats
```

or by using the download button and extract the zipped files.
<br> Move to the copied folder, then serve the folder over a local HTTP server at the port `8000` with the command:
```
python -m http.server 8000
``` 

Open the `localhost:8000` address on any browser, and upload the gpx traces populate the dashboard with your rides and dive into the analysis. 


## Disclaimer

This application was built just to test new LLMs and have fun with them, and aims at extracting and computing as much analysis as possible from our own data, accessing premiums features that are otherwise only available behind a subscription plan. 
Given the purpose of the project, all estimation and calculation may not be precise and correct, and are not intended for training purposes 

