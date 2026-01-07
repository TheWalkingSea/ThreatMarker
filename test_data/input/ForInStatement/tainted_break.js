var count = 0;

for (var key in tainted) {
    if (key == "stop") {
        break;
    }
    count++;
}

count;
