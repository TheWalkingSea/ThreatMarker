var outer = [1, 2];
var inner = [3, 4];
var sum = 0;

{
  {
    1;
    {
      {
        3;
        sum = 4;
      }
      {
        4;
        sum = 9;
      }
    }
  }
  {
    2;
    {
      {
        3;
        sum = 14;
      }
      {
        4;
        sum = 20;
      }
    }
  }
}

20;